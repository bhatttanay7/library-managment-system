import 'dotenv/config'
import { readFile } from 'node:fs/promises'
import { pool } from './pool.js'
import { resetCatalog, seedCatalog } from './catalog.js'
import { hashPassword } from '../security.js'

const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
const defaultTheme = { primary: '#2e4737', background: '#f6f7f4', text: '#20251f' }
const defaultMenus = [
  ['/', 'Overview', 'LayoutDashboard', 'all', 10],
  ['/books', 'Browse books', 'BookOpen', 'all', 20],
  ['/my-books', 'My requests', 'BookMarked', 'member', 30],
  ['/admin/loans', 'Loan board', 'Activity', 'admin', 40],
  ['/admin/books', 'Manage books', 'BookPlus', 'admin', 50],
  ['/admin/members', 'Members', 'Users', 'admin', 60],
  ['/admin/reports', 'Reports & activity', 'ChartNoAxesColumn', 'admin', 70],
  ['/settings', 'Settings', 'Settings2', 'all', 80],
  ['/admin/settings', 'Theme & menu', 'Palette', 'admin', 90],
]
const migrate = async () => {
  await pool.query(schema)
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(32);
    ALTER TABLE members ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE members ADD COLUMN IF NOT EXISTS phone VARCHAR(32);
    ALTER TABLE members ADD COLUMN IF NOT EXISTS address TEXT;
    ALTER TABLE members ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
    CREATE UNIQUE INDEX IF NOT EXISTS members_user_id_unique ON members(user_id);
    UPDATE users u SET phone=m.phone FROM members m WHERE m.user_id=u.id AND u.phone IS NULL AND m.phone IS NOT NULL;

    ALTER TABLE books ADD COLUMN IF NOT EXISTS public_id UUID;
    UPDATE books SET public_id=gen_random_uuid() WHERE public_id IS NULL;
    ALTER TABLE books ALTER COLUMN public_id SET DEFAULT gen_random_uuid();
    ALTER TABLE books ALTER COLUMN public_id SET NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS books_public_id_unique ON books(public_id);

    ALTER TABLE books ADD COLUMN IF NOT EXISTS description TEXT;
    ALTER TABLE books ADD COLUMN IF NOT EXISTS published_year SMALLINT;
    ALTER TABLE books ADD COLUMN IF NOT EXISTS cover_url TEXT;
    ALTER TABLE books ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE books ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    ALTER TABLE loans DROP CONSTRAINT IF EXISTS loans_status_check;
    ALTER TABLE loans DROP CONSTRAINT IF EXISTS loans_request_type_check;
    ALTER TABLE loans ADD COLUMN IF NOT EXISTS requested_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE loans ADD COLUMN IF NOT EXISTS approved_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE loans ADD COLUMN IF NOT EXISTS request_type VARCHAR(16) NOT NULL DEFAULT 'offline';
    ALTER TABLE loans ADD COLUMN IF NOT EXISTS requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    ALTER TABLE loans ADD COLUMN IF NOT EXISTS notes TEXT;
    ALTER TABLE loans ALTER COLUMN borrowed_at DROP NOT NULL;
    UPDATE loans SET status = 'borrowed' WHERE status = 'active';
    ALTER TABLE loans ALTER COLUMN status SET DEFAULT 'pending';
    ALTER TABLE loans ADD CONSTRAINT loans_status_check CHECK (status IN ('pending', 'borrowed', 'returned', 'rejected'));
    ALTER TABLE loans ADD CONSTRAINT loans_request_type_check CHECK (request_type IN ('online', 'offline'));
    ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE;
  `)
}

try {
  await migrate()
  if (process.argv.includes('--reset')) await resetCatalog()

  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase()
  const adminPassword = process.env.ADMIN_PASSWORD
  if (adminEmail && adminPassword && adminPassword !== 'change_me_before_first_run') {
    const passwordHash = await hashPassword(adminPassword)
    await pool.query(
      `INSERT INTO users(email, full_name, password_hash, role)
       VALUES($1, $2, $3, 'admin')
       ON CONFLICT(email) DO UPDATE SET full_name=EXCLUDED.full_name, password_hash=EXCLUDED.password_hash, role='admin', is_active=TRUE, updated_at=NOW()`,
      [adminEmail, process.env.ADMIN_NAME || 'Library Administrator', passwordHash],
    )
    console.log(`Admin account configured for ${adminEmail}.`)
  } else {
    console.warn('Admin seed skipped. Set ADMIN_EMAIL and ADMIN_PASSWORD in .env.')
  }

  await pool.query('INSERT INTO app_settings(setting_key,setting_value) VALUES($1,$2::jsonb) ON CONFLICT(setting_key) DO NOTHING', ['theme', JSON.stringify(defaultTheme)])
  for (const [path, label, icon, visibility, order] of defaultMenus) {
    await pool.query('UPDATE menu_items SET is_default=TRUE WHERE path=$1 AND label=$2 AND is_default=FALSE', [path, label])
    await pool.query('INSERT INTO menu_items(path,label,icon,visibility,display_order,is_default) SELECT $1::varchar,$2::varchar,$3::varchar,$4::varchar,$5::integer,TRUE WHERE NOT EXISTS(SELECT 1 FROM menu_items WHERE path=$1::varchar AND is_default=TRUE)', [path, label, icon, visibility, order])
  }

  const bookCount = await seedCatalog()
  console.log(`Database is ready. Catalog currently contains ${bookCount} books.`)
} catch (error) {
  console.error('Could not initialize the database:', error.message)
  process.exitCode = 1
} finally { await pool.end() }
