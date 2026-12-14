import 'dotenv/config'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import fastifyStatic from '@fastify/static'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pool } from './db/pool.js'
import { createToken, hashPassword, readToken, verifyPassword } from './security.js'

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be set to a random value of at least 32 characters in .env')
}

const app = Fastify({ logger: true, bodyLimit: 1_048_576 })
await app.register(cors, { origin: process.env.NODE_ENV === 'production' ? false : true })
const db = (sql, values = []) => pool.query(sql, values)
const fail = (reply, error) => {
  app.log.error(error)
  const status = error.code === '23505' ? 409 : error.code === '23503' ? 400 : 500
  const message = error.code === '23505' ? 'That record already exists.' : status === 500 ? 'Something went wrong.' : error.message
  return reply.code(status).send({ error: message })
}
const cleanUser = ({ id, email, full_name, role, created_at, phone = null }) => ({ id, email, name: full_name, role, created_at, phone })
const defaultTheme = { primary: '#2e4737', background: '#f6f7f4', text: '#20251f' }
const menuPaths = new Set(['/', '/books', '/my-books', '/admin/loans', '/admin/books', '/admin/members', '/admin/reports', '/settings', '/admin/settings'])
const menuIcons = new Set(['LayoutDashboard', 'BookOpen', 'BookMarked', 'Activity', 'BookPlus', 'Users', 'ChartNoAxesColumn', 'Settings2', 'Palette', 'Library'])
const getUser = async (request) => {
  const header = request.headers.authorization || ''
  const payload = header.startsWith('Bearer ') ? readToken(header.slice(7)) : null
  if (!payload) return null
  const result = await db('SELECT id,email,full_name,role,created_at,phone FROM users WHERE id=$1 AND is_active=TRUE', [payload.sub])
  return result.rows[0] || null
}
const requireUser = async (request, reply) => {
  try { request.user = await getUser(request) } catch { request.user = null }
  if (!request.user) return reply.code(401).send({ error: 'Please sign in to continue.' })
}
const requireAdmin = async (request, reply) => {
  await requireUser(request, reply)
  if (reply.sent) return
  if (request.user.role !== 'admin') return reply.code(403).send({ error: 'Administrator access is required.' })
}
const audit = (actorId, action, entityType, entityId, details = {}) => db(
  'INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5)',
  [actorId || null, action, entityType, entityId || null, JSON.stringify(details)],
)
const pageArgs = (query) => {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1)
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 12))
  return { page, limit, offset: (page - 1) * limit }
}
const paginated = (items, total, page, limit) => ({ items, total: Number(total), page, limit, pages: Math.max(1, Math.ceil(Number(total) / limit)) })

app.get('/api/health', async () => ({ ok: true }))

app.post('/api/auth/register', async (request, reply) => {
  const name = String(request.body?.name || '').trim()
  const email = String(request.body?.email || '').trim().toLowerCase()
  const password = String(request.body?.password || '')
  const phone = String(request.body?.phone || '').trim() || null
  if (name.length < 2 || name.length > 180 || !/^\S+@\S+\.\S+$/.test(email) || password.length < 10 || password.length > 200) {
    return reply.code(400).send({ error: 'Enter a valid name and email, and use a password with at least 10 characters.' })
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const created = await client.query(
      "INSERT INTO users(email,full_name,phone,password_hash,role) VALUES($1,$2,$3,$4,'member') RETURNING id,email,full_name,role,created_at,phone",
      [email, name, phone, await hashPassword(password)],
    )
    const user = created.rows[0]
    await client.query(
      "INSERT INTO members(user_id,name,email,member_code,phone) VALUES($1,$2,$3,'MBR-' || LPAD(nextval('members_id_seq')::text,6,'0'),$4)",
      [user.id, name, email, phone],
    )
    await client.query('COMMIT')
    return reply.code(201).send({ token: createToken(user), user: cleanUser(user) })
  } catch (error) {
    await client.query('ROLLBACK')
    return fail(reply, error)
  } finally { client.release() }
})

app.post('/api/auth/login', async (request, reply) => {
  const email = String(request.body?.email || '').trim().toLowerCase()
  const password = String(request.body?.password || '')
  try {
    const result = await db('SELECT id,email,full_name,role,password_hash,created_at,is_active,phone FROM users WHERE email=$1', [email])
    const user = result.rows[0]
    if (!user || !user.is_active || !(await verifyPassword(password, user.password_hash))) {
      return reply.code(401).send({ error: 'Email or password is incorrect.' })
    }
    return { token: createToken(user), user: cleanUser(user) }
  } catch (error) { return fail(reply, error) }
})

app.get('/api/auth/me', { preHandler: requireUser }, async (request) => ({ user: cleanUser(request.user) }))

app.patch('/api/auth/profile', { preHandler: requireUser }, async (request, reply) => {
  const name = String(request.body?.name || '').trim()
  const phone = String(request.body?.phone || '').trim() || null
  if (name.length < 2 || name.length > 180) return reply.code(400).send({ error: 'Enter a name between 2 and 180 characters.' })
  try {
    await db('UPDATE users SET full_name=$1,phone=$2,updated_at=NOW() WHERE id=$3', [name, phone, request.user.id])
    await db('UPDATE members SET name=$1,phone=$2 WHERE user_id=$3', [name, phone, request.user.id])
    const user = (await db('SELECT id,email,full_name,role,created_at,phone FROM users WHERE id=$1', [request.user.id])).rows[0]
    return { user: cleanUser(user) }
  } catch (error) { return fail(reply, error) }
})

app.patch('/api/auth/password', { preHandler: requireUser }, async (request, reply) => {
  const currentPassword = String(request.body?.current_password || '')
  const newPassword = String(request.body?.new_password || '')
  if (newPassword.length < 10 || newPassword.length > 200) return reply.code(400).send({ error: 'Your new password must contain 10 to 200 characters.' })
  try {
    const result = await db('SELECT password_hash FROM users WHERE id=$1 AND is_active=TRUE', [request.user.id])
    if (!result.rowCount || !(await verifyPassword(currentPassword, result.rows[0].password_hash))) {
      return reply.code(400).send({ error: 'Your current password is incorrect.' })
    }
    await db('UPDATE users SET password_hash=$1,updated_at=NOW() WHERE id=$2', [await hashPassword(newPassword), request.user.id])
    await audit(request.user.id, 'account.password_changed', 'user', request.user.id)
    return { ok: true }
  } catch (error) { return fail(reply, error) }
})

app.get('/api/genres', async () => (await db('SELECT DISTINCT genre AS name FROM books WHERE is_active=TRUE ORDER BY genre')).rows.map((r) => r.name))

app.get('/api/settings/theme', async () => {
  try {
    const result = await db("SELECT setting_value FROM app_settings WHERE setting_key='theme'")
    return result.rows[0]?.setting_value || defaultTheme
  } catch { return defaultTheme }
})

app.get('/api/menu', async (request) => {
  let role = 'public'
  try { role = (await getUser(request))?.role || role } catch {}
  try {
    return (await db(`SELECT id,path,label,icon,visibility,display_order FROM menu_items WHERE is_active=TRUE AND (visibility='all' OR visibility=$1 OR ($1='admin' AND visibility='member')) ORDER BY display_order,id`, [role])).rows
  } catch {
    return [
      { path: '/', label: 'Overview', icon: 'LayoutDashboard', visibility: 'all', display_order: 10 },
      { path: '/books', label: 'Browse books', icon: 'BookOpen', visibility: 'all', display_order: 20 },
      { path: '/settings', label: 'Settings', icon: 'Settings2', visibility: 'all', display_order: 30 },
    ]
  }
})

app.get('/api/admin/menu', { preHandler: requireAdmin }, async (_, reply) => {
  try { return (await db('SELECT id,path,label,icon,visibility,display_order,is_active FROM menu_items ORDER BY display_order,id')).rows }
  catch (error) { return fail(reply, error) }
})

app.post('/api/admin/menu', { preHandler: requireAdmin }, async (request, reply) => {
  const { path, label, icon = 'BookOpen', visibility = 'all', display_order } = request.body || {}
  if (!menuPaths.has(path) || !String(label || '').trim() || String(label).trim().length > 80 || !menuIcons.has(icon) || !['all', 'member', 'admin'].includes(visibility)) {
    return reply.code(400).send({ error: 'Choose an existing page, a label, an available icon and a valid visibility.' })
  }
  try {
    const result = await db('INSERT INTO menu_items(path,label,icon,visibility,display_order) VALUES($1,$2,$3,$4,$5) RETURNING id,path,label,icon,visibility,display_order,is_active', [path, label.trim(), icon, visibility, Number.isInteger(Number(display_order)) ? Number(display_order) : 100])
    await audit(request.user.id, 'menu_item.created', 'menu_item', result.rows[0].id)
    return reply.code(201).send(result.rows[0])
  } catch (error) { return fail(reply, error) }
})

app.patch('/api/admin/menu/:id', { preHandler: requireAdmin }, async (request, reply) => {
  const { label, icon, visibility, display_order, is_active } = request.body || {}
  if (label != null && (!String(label).trim() || String(label).trim().length > 80)) return reply.code(400).send({ error: 'Menu labels must contain 1 to 80 characters.' })
  if (icon != null && !menuIcons.has(icon)) return reply.code(400).send({ error: 'Choose an available menu icon.' })
  if (visibility != null && !['all', 'member', 'admin'].includes(visibility)) return reply.code(400).send({ error: 'Choose public, member or admin visibility.' })
  if (display_order != null && !Number.isInteger(Number(display_order))) return reply.code(400).send({ error: 'Menu order must be a whole number.' })
  if (is_active != null && typeof is_active !== 'boolean') return reply.code(400).send({ error: 'Menu visibility must be enabled or disabled.' })
  try {
    const result = await db(`UPDATE menu_items SET label=COALESCE($2,label),icon=COALESCE($3,icon),visibility=COALESCE($4,visibility),display_order=COALESCE($5,display_order),is_active=COALESCE($6,is_active),updated_at=NOW() WHERE id=$1 RETURNING id,path,label,icon,visibility,display_order,is_active`, [request.params.id, label == null ? null : String(label).trim(), icon ?? null, visibility ?? null, display_order == null ? null : Number(display_order), is_active ?? null])
    if (!result.rowCount) return reply.code(404).send({ error: 'Menu item not found.' })
    await audit(request.user.id, 'menu_item.updated', 'menu_item', result.rows[0].id)
    return result.rows[0]
  } catch (error) { return fail(reply, error) }
})

app.put('/api/admin/settings/theme', { preHandler: requireAdmin }, async (request, reply) => {
  const { primary, background, text } = request.body || {}
  const validColor = (value) => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
  if (![primary, background, text].every(validColor)) return reply.code(400).send({ error: 'Choose valid six-digit hex colors for all three theme fields.' })
  const theme = { primary: primary.toLowerCase(), background: background.toLowerCase(), text: text.toLowerCase() }
  try {
    await db("INSERT INTO app_settings(setting_key,setting_value,updated_by) VALUES('theme',$1::jsonb,$2) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_by=EXCLUDED.updated_by,updated_at=NOW()", [JSON.stringify(theme), request.user.id])
    await audit(request.user.id, 'theme.updated', 'theme', null, theme)
    return theme
  } catch (error) { return fail(reply, error) }
})

app.get('/api/books', async (request, reply) => {
  const { page, limit, offset } = pageArgs(request.query)
  const q = `%${String(request.query.q || '').trim()}%`
  const genre = String(request.query.genre || '').trim()
  const availability = String(request.query.availability || '')
  const values = [q, genre, availability]
  const where = `b.is_active=TRUE AND ($1='%%' OR b.title ILIKE $1 OR b.author ILIKE $1 OR b.isbn ILIKE $1) AND ($2='' OR b.genre=$2) AND ($3='' OR ($3='available' AND b.available_copies - COALESCE((SELECT COUNT(*) FROM loans p WHERE p.book_id=b.id AND p.status='pending'),0)>0) OR ($3='unavailable' AND b.available_copies - COALESCE((SELECT COUNT(*) FROM loans p WHERE p.book_id=b.id AND p.status='pending'),0)=0))`
  try {
    const [count, rows] = await Promise.all([
      db(`SELECT COUNT(*)::int AS total FROM books b WHERE ${where}`, values),
      db(`SELECT b.*, GREATEST(0,b.available_copies-COALESCE(p.pending_count,0))::int AS reservable_copies FROM books b LEFT JOIN (SELECT book_id,COUNT(*)::int AS pending_count FROM loans WHERE status='pending' GROUP BY book_id) p ON p.book_id=b.id WHERE ${where} ORDER BY b.title LIMIT $4 OFFSET $5`, [...values, limit, offset]),
    ])
    return paginated(rows.rows, count.rows[0].total, page, limit)
  } catch (error) { return fail(reply, error) }
})

app.get('/api/books/:id', async (request, reply) => {
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(request.params.id)) return reply.code(404).send({ error: 'Book not found.' })
  try {
    const result = await db(`SELECT b.*, GREATEST(0,b.available_copies-COALESCE(p.pending_count,0))::int AS reservable_copies FROM books b LEFT JOIN (SELECT book_id,COUNT(*)::int AS pending_count FROM loans WHERE status='pending' GROUP BY book_id) p ON p.book_id=b.id WHERE b.public_id=$1::uuid AND b.is_active=TRUE`, [request.params.id])
    if (!result.rowCount) return reply.code(404).send({ error: 'Book not found.' })
    return result.rows[0]
  } catch (error) { return fail(reply, error) }
})

app.post('/api/books', { preHandler: requireAdmin }, async (request, reply) => {
  const { title, author, genre = 'General', isbn, description, published_year, total_copies = 1, cover_url } = request.body || {}
  if (!String(title || '').trim() || !String(author || '').trim() || !Number.isInteger(Number(total_copies)) || Number(total_copies) < 1) return reply.code(400).send({ error: 'Title, author and at least one copy are required.' })
  try {
    const result = await db('INSERT INTO books(title,author,genre,isbn,description,published_year,cover_url,total_copies,available_copies) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING *', [title.trim(), author.trim(), genre.trim(), isbn?.trim() || null, description?.trim() || null, Number(published_year) || null, cover_url?.trim() || null, Number(total_copies)])
    await audit(request.user.id, 'book.created', 'book', result.rows[0].id)
    return reply.code(201).send(result.rows[0])
  } catch (error) { return fail(reply, error) }
})

app.patch('/api/books/:id', { preHandler: requireAdmin }, async (request, reply) => {
  const { title, author, genre, isbn, description, published_year, total_copies, cover_url, is_active } = request.body || {}
  try {
    const result = await db(`UPDATE books b SET title=COALESCE($2,b.title),author=COALESCE($3,b.author),genre=COALESCE($4,b.genre),isbn=COALESCE($5,b.isbn),description=COALESCE($6,b.description),published_year=COALESCE($7,b.published_year),cover_url=COALESCE($8,b.cover_url),total_copies=COALESCE($9,b.total_copies),available_copies=COALESCE($9,b.total_copies)-((SELECT COUNT(*) FROM loans l WHERE l.book_id=b.id AND l.status='borrowed')::int),is_active=COALESCE($10,b.is_active),updated_at=NOW() WHERE b.id=$1 AND COALESCE($9,b.total_copies)>=((SELECT COUNT(*) FROM loans l WHERE l.book_id=b.id AND l.status='borrowed')::int) RETURNING b.*`, [request.params.id, title?.trim() || null, author?.trim() || null, genre?.trim() || null, isbn?.trim() || null, description?.trim() || null, Number(published_year) || null, cover_url?.trim() || null, total_copies == null ? null : Number(total_copies), typeof is_active === 'boolean' ? is_active : null])
    if (!result.rowCount) return reply.code(400).send({ error: 'Book was not found or copy count is lower than copies already borrowed.' })
    await audit(request.user.id, 'book.updated', 'book', request.params.id)
    return result.rows[0]
  } catch (error) { return fail(reply, error) }
})

app.get('/api/members', { preHandler: requireAdmin }, async (request, reply) => {
  const { page, limit, offset } = pageArgs(request.query)
  const q = `%${String(request.query.q || '').trim()}%`
  try {
    const [count, rows] = await Promise.all([
      db('SELECT COUNT(*)::int AS total FROM members WHERE name ILIKE $1 OR email ILIKE $1 OR member_code ILIKE $1', [q]),
      db(`SELECT m.*,u.role,COALESCE(x.active_loans,0)::int AS active_loans,COALESCE(x.pending_requests,0)::int AS pending_requests FROM members m LEFT JOIN users u ON u.id=m.user_id LEFT JOIN (SELECT member_id,COUNT(*) FILTER(WHERE status='borrowed') AS active_loans,COUNT(*) FILTER(WHERE status='pending') AS pending_requests FROM loans GROUP BY member_id) x ON x.member_id=m.id WHERE m.name ILIKE $1 OR m.email ILIKE $1 OR m.member_code ILIKE $1 ORDER BY m.joined_on DESC LIMIT $2 OFFSET $3`, [q, limit, offset]),
    ])
    return paginated(rows.rows, count.rows[0].total, page, limit)
  } catch (error) { return fail(reply, error) }
})

app.patch('/api/members/:id', { preHandler: requireAdmin }, async (request, reply) => {
  const isActive = request.body?.is_active
  if (typeof isActive !== 'boolean') return reply.code(400).send({ error: 'is_active must be true or false.' })
  try {
    const result = await db('UPDATE members SET is_active=$2 WHERE id=$1 RETURNING id,name,email,member_code,is_active', [request.params.id, isActive])
    if (!result.rowCount) return reply.code(404).send({ error: 'Member not found.' })
    if (result.rows[0].id) await db('UPDATE users SET is_active=$2,updated_at=NOW() WHERE id=(SELECT user_id FROM members WHERE id=$1)', [request.params.id, isActive])
    return result.rows[0]
  } catch (error) { return fail(reply, error) }
})

app.get('/api/loans', { preHandler: requireUser }, async (request, reply) => {
  const { page, limit, offset } = pageArgs(request.query)
  const status = String(request.query.status || '')
  const params = [status]
  let scope = ''
  if (request.user.role !== 'admin') {
    scope = ' AND l.member_id=(SELECT id FROM members WHERE user_id=$2)'
    params.push(request.user.id)
  }
  try {
    const [count, rows] = await Promise.all([
      db(`SELECT COUNT(*)::int AS total FROM loans l WHERE ($1='' OR l.status=$1)${scope}`, params),
      db(`SELECT l.*,b.title AS book_title,b.author AS book_author,b.cover_url,m.name AS member_name,m.member_code,u.email AS member_email FROM loans l JOIN books b ON b.id=l.book_id JOIN members m ON m.id=l.member_id LEFT JOIN users u ON u.id=m.user_id WHERE ($1='' OR l.status=$1)${scope} ORDER BY CASE l.status WHEN 'pending' THEN 0 WHEN 'borrowed' THEN 1 ELSE 2 END,l.requested_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, limit, offset]),
    ])
    return paginated(rows.rows, count.rows[0].total, page, limit)
  } catch (error) { return fail(reply, error) }
})

app.post('/api/loans', { preHandler: requireUser }, async (request, reply) => {
  const bookId = Number(request.body?.book_id)
  const isOffline = request.user.role === 'admin' && request.body?.request_type === 'offline'
  const dueDate = request.body?.due_date && !Number.isNaN(Date.parse(request.body.due_date)) ? new Date(request.body.due_date) : new Date(Date.now() + 14 * 86400000)
  if (!Number.isInteger(bookId)) return reply.code(400).send({ error: 'Choose a valid book.' })
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const book = await client.query('SELECT * FROM books WHERE id=$1 AND is_active=TRUE FOR UPDATE', [bookId])
    if (!book.rowCount) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Book not found.' }) }
    const memberResult = request.user.role === 'admin' && request.body?.member_id
      ? await client.query('SELECT id FROM members WHERE id=$1 AND is_active=TRUE', [request.body.member_id])
      : await client.query('SELECT id FROM members WHERE user_id=$1 AND is_active=TRUE', [request.user.id])
    if (!memberResult.rowCount) { await client.query('ROLLBACK'); return reply.code(400).send({ error: 'Choose an active library member.' }) }
    const inUse = await client.query("SELECT COUNT(*)::int AS count FROM loans WHERE book_id=$1 AND status IN ('pending','borrowed')", [bookId])
    if (book.rows[0].available_copies - Number(inUse.rows[0].count) < 1) { await client.query('ROLLBACK'); return reply.code(409).send({ error: 'All copies are borrowed or reserved. Try another available book.' }) }
    const status = isOffline ? 'borrowed' : 'pending'
    const result = await client.query(`INSERT INTO loans(book_id,member_id,requested_by,approved_by,request_type,borrowed_at,due_date,status,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [bookId, memberResult.rows[0].id, request.user.id, isOffline ? request.user.id : null, isOffline ? 'offline' : 'online', isOffline ? new Date() : null, dueDate, status, request.body?.notes?.trim() || null])
    if (isOffline) await client.query('UPDATE books SET available_copies=available_copies-1,updated_at=NOW() WHERE id=$1', [bookId])
    await client.query('COMMIT')
    await audit(request.user.id, isOffline ? 'loan.offline_created' : 'loan.requested', 'loan', result.rows[0].id)
    return reply.code(201).send({ id: result.rows[0].id, status })
  } catch (error) {
    await client.query('ROLLBACK')
    return fail(reply, error)
  } finally { client.release() }
})

app.patch('/api/loans/:id/cancel', { preHandler: requireUser }, async (request, reply) => {
  try {
    const result = request.user.role === 'admin'
      ? await db("UPDATE loans SET status='rejected' WHERE id=$1 AND status='pending' RETURNING id", [request.params.id])
      : await db("UPDATE loans SET status='rejected' WHERE id=$1 AND status='pending' AND member_id=(SELECT id FROM members WHERE user_id=$2) RETURNING id", [request.params.id, request.user.id])
    if (!result.rowCount) return reply.code(404).send({ error: 'Pending request not found.' })
    await audit(request.user.id, 'loan.request_canceled', 'loan', result.rows[0].id)
    return { ok: true }
  } catch (error) { return fail(reply, error) }
})

app.patch('/api/loans/:id/status', { preHandler: requireAdmin }, async (request, reply) => {
  const status = String(request.body?.status || '')
  if (!['borrowed', 'returned', 'rejected'].includes(status)) return reply.code(400).send({ error: 'Choose a valid loan status.' })
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query('SELECT * FROM loans WHERE id=$1 FOR UPDATE', [request.params.id])
    if (!result.rowCount) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Loan request not found.' }) }
    const loan = result.rows[0]
    const allowed = (loan.status === 'pending' && ['borrowed', 'rejected'].includes(status)) || (loan.status === 'borrowed' && status === 'returned')
    if (!allowed) { await client.query('ROLLBACK'); return reply.code(409).send({ error: `Cannot change ${loan.status} to ${status}.` }) }
    if (loan.status === 'pending' && status === 'borrowed') {
      const book = await client.query('SELECT available_copies,is_active FROM books WHERE id=$1 FOR UPDATE', [loan.book_id])
      const member = await client.query('SELECT is_active FROM members WHERE id=$1', [loan.member_id])
      if (!book.rowCount || !book.rows[0].is_active || !member.rowCount || !member.rows[0].is_active) { await client.query('ROLLBACK'); return reply.code(409).send({ error: 'This book or member is no longer active.' }) }
      const otherPending = await client.query("SELECT COUNT(*)::int AS count FROM loans WHERE book_id=$1 AND status='pending' AND id<>$2", [loan.book_id, loan.id])
      if (book.rows[0].available_copies - Number(otherPending.rows[0].count) < 1) { await client.query('ROLLBACK'); return reply.code(409).send({ error: 'No free copy is available to approve this request.' }) }
      await client.query('UPDATE books SET available_copies=available_copies-1,updated_at=NOW() WHERE id=$1', [loan.book_id])
    }
    if (loan.status === 'borrowed' && status === 'returned') await client.query('UPDATE books SET available_copies=LEAST(total_copies,available_copies+1),updated_at=NOW() WHERE id=$1', [loan.book_id])
    await client.query("UPDATE loans SET status=$2::varchar,approved_by=$3,borrowed_at=CASE WHEN $2::varchar='borrowed' THEN COALESCE(borrowed_at,NOW()) ELSE borrowed_at END,returned_at=CASE WHEN $2::varchar='returned' THEN NOW() ELSE returned_at END WHERE id=$1", [loan.id, status, request.user.id])
    await client.query('COMMIT')
    await audit(request.user.id, `loan.${status}`, 'loan', loan.id)
    return { ok: true, status }
  } catch (error) {
    await client.query('ROLLBACK')
    return fail(reply, error)
  } finally { client.release() }
})

app.get('/api/dashboard', { preHandler: requireUser }, async (request) => {
  const [books, counts, recent] = await Promise.all([
    db('SELECT COUNT(*)::int AS titles,COALESCE(SUM(total_copies),0)::int AS copies FROM books WHERE is_active=TRUE'),
    db(`SELECT COUNT(*) FILTER(WHERE status='pending')::int AS pending,COUNT(*) FILTER(WHERE status='borrowed')::int AS borrowed,COUNT(*) FILTER(WHERE status='returned')::int AS returned FROM loans ${request.user.role === 'admin' ? '' : 'WHERE member_id=(SELECT id FROM members WHERE user_id=$1)'}`, request.user.role === 'admin' ? [] : [request.user.id]),
    db(`SELECT l.id,l.status,l.requested_at,l.due_date,b.title AS book_title,m.name AS member_name FROM loans l JOIN books b ON b.id=l.book_id JOIN members m ON m.id=l.member_id ${request.user.role === 'admin' ? '' : 'WHERE l.member_id=(SELECT id FROM members WHERE user_id=$1)'} ORDER BY l.requested_at DESC LIMIT 8`, request.user.role === 'admin' ? [] : [request.user.id]),
  ])
  return { catalog: books.rows[0], loans: counts.rows[0], recent: recent.rows }
})

app.get('/api/admin/activity', { preHandler: requireAdmin }, async (request, reply) => {
  const { page, limit, offset } = pageArgs(request.query)
  try {
    const [count, rows] = await Promise.all([
      db('SELECT COUNT(*)::int AS total FROM audit_logs'),
      db('SELECT a.*,u.full_name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.created_at DESC LIMIT $1 OFFSET $2', [limit, offset]),
    ])
    return paginated(rows.rows, count.rows[0].total, page, limit)
  } catch (error) { return fail(reply, error) }
})

app.get('/api/*', async (_, reply) => reply.code(404).send({ error: 'API route not found.' }))

if (process.env.NODE_ENV === 'production') {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  await app.register(fastifyStatic, {
    root: resolve(projectRoot, 'dist'),
    prefix: '/',
    wildcard: false,
  })
  app.setNotFoundHandler((request, reply) => {
    if (request.method === 'GET' || request.method === 'HEAD') {
      return reply.type('text/html').sendFile('index.html')
    }
    return reply.code(404).send({ error: 'Not found.' })
  })
}

const port = Number(process.env.PORT || 3001)
try { await app.listen({ port, host: '0.0.0.0' }) } catch (error) { app.log.error(error); process.exit(1) }
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); await pool.end(); process.exit(0) })
