import { pool } from './pool.js'

const genres = ['Literary fiction', 'Mystery', 'Fantasy', 'Science fiction', 'History', 'Biography', 'Science', 'Personal growth', 'Romance', 'Travel']
const firstWords = ['Amber', 'Hidden', 'Quiet', 'Silver', 'Distant', 'Last', 'Wild', 'Forgotten', 'Winter', 'Golden', 'Small', 'Secret', 'Open', 'Brave', 'Midnight', 'Paper', 'Bright', 'Lost', 'Faraway', 'Shifting', 'Gentle', 'New', 'Endless', 'Fading', 'Northern', 'Beneath', 'Borrowed', 'Beautiful', 'Electric', 'Summer']
const secondWords = ['Garden', 'Library', 'Harbor', 'Map', 'River', 'House', 'Mountain', 'Archive', 'Compass', 'Orchard', 'Station', 'Lantern', 'Voyage', 'Letters', 'Sky', 'Road', 'Clock', 'Promise', 'City', 'Forest', 'Island', 'Story', 'Window', 'Ocean', 'Valley', 'Museum', 'Door', 'Kingdom', 'Atlas', 'Memory']
const authors = ['Avery Rowan', 'Nina Ellis', 'Theo Bennett', 'Mira Shah', 'Julian Hart', 'Leah Morgan', 'Samira Cole', 'Elliot James', 'Rhea Kapoor', 'Noah Ellis', 'Amara Reed', 'Leo Bennett', 'Iris Campbell', 'Arjun Mehta', 'Clara Woods', 'Owen Parker', 'Zara Williams', 'Miles Cooper', 'Talia Brooks', 'Evan Clarke', 'Sana Iyer', 'Felix Turner', 'Maya Lewis', 'Rory Singh', 'Elena Price', 'Asha Martin', 'Hugo Patel', 'Lena Scott', 'Devon Bailey', 'Anya Foster']

export async function seedCatalog() {
  const count = Number((await pool.query('SELECT COUNT(*)::int AS count FROM books')).rows[0].count)
  if (count) {
    await pool.query('INSERT INTO genres(name) SELECT DISTINCT genre FROM books WHERE genre IS NOT NULL ON CONFLICT(name) DO NOTHING')
    await pool.query('INSERT INTO book_genres(book_id,genre_id) SELECT b.id,g.id FROM books b JOIN genres g ON g.name=b.genre ON CONFLICT DO NOTHING')
    return count
  }
  const records = []
  for (let i = 0; i < firstWords.length; i++) {
    for (let j = 0; j < secondWords.length; j++) {
      const serial = records.length
      records.push({
        title: `The ${firstWords[i]} ${secondWords[j]}`,
        author: authors[(serial * 7 + i) % authors.length],
        genre: genres[(i + j) % genres.length],
        copies: 2 + (serial % 3),
        year: 1980 + (serial % 46),
      })
    }
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`INSERT INTO books(title,author,genre,published_year,total_copies,available_copies)
      SELECT title,author,genre,published_year,copies,copies FROM jsonb_to_recordset($1::jsonb)
      AS item(title text,author text,genre text,published_year smallint,copies integer)
      ON CONFLICT DO NOTHING`, [JSON.stringify(records.map(({ title, author, genre, year, copies }) => ({ title, author, genre, published_year: year, copies })))])
    await client.query('INSERT INTO genres(name) SELECT DISTINCT genre FROM books ON CONFLICT(name) DO NOTHING')
    await client.query('INSERT INTO book_genres(book_id,genre_id) SELECT b.id,g.id FROM books b JOIN genres g ON g.name=b.genre ON CONFLICT DO NOTHING')
    await client.query('COMMIT')
    return records.length
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function resetCatalog() {
  await pool.query('TRUNCATE TABLE audit_logs, loans, book_genres, members, books, users RESTART IDENTITY CASCADE')
}
