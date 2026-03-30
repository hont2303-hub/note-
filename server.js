const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const Database = require('better-sqlite3');
const path = require('path');

const app = express();
const db = new Database('note.db');

// DB初期化
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    balance INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS articles (
    id TEXT PRIMARY KEY,
    author_id TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    preview TEXT NOT NULL,
    price INTEGER NOT NULL DEFAULT 0,
    published INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (author_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS purchases (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    article_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    purchased_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, article_id),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (article_id) REFERENCES articles(id)
  );
`);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: 'note-secret-key',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 60 * 60 * 1000 }
}));

// ミドルウェア: 認証チェック
function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: '未ログインです' });
  next();
}

// ============ 認証 API ============

// 会員登録
app.post('/api/register', (req, res) => {
  const { username, email, password } = req.body;
  if (!username || !email || !password) return res.status(400).json({ error: '全項目を入力してください' });
  const hashed = bcrypt.hashSync(password, 10);
  const id = uuidv4();
  try {
    db.prepare('INSERT INTO users (id, username, email, password, balance) VALUES (?, ?, ?, ?, 1000)').run(id, username, email, hashed);
    req.session.userId = id;
    req.session.username = username;
    res.json({ ok: true, username, balance: 1000 });
  } catch (e) {
    res.status(400).json({ error: 'ユーザー名またはメールが既に使われています' });
  }
});

// ログイン
app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !bcrypt.compareSync(password, user.password)) {
    return res.status(401).json({ error: 'メールまたはパスワードが違います' });
  }
  req.session.userId = user.id;
  req.session.username = user.username;
  res.json({ ok: true, username: user.username, balance: user.balance });
});

// ログアウト
app.post('/api/logout', (req, res) => {
  req.session.destroy();
  res.json({ ok: true });
});

// 現在のユーザー情報
app.get('/api/me', (req, res) => {
  if (!req.session.userId) return res.json({ loggedIn: false });
  const user = db.prepare('SELECT id, username, balance FROM users WHERE id = ?').get(req.session.userId);
  res.json({ loggedIn: true, ...user });
});

// ============ 記事 API ============

// 記事一覧
app.get('/api/articles', (req, res) => {
  const articles = db.prepare(`
    SELECT a.id, a.title, a.preview, a.price, a.created_at,
           u.username as author_name
    FROM articles a JOIN users u ON a.author_id = u.id
    WHERE a.published = 1
    ORDER BY a.created_at DESC
  `).all();
  res.json(articles);
});

// 記事詳細 (本文はログイン済み購入者 or 無料のみ)
app.get('/api/articles/:id', (req, res) => {
  const article = db.prepare(`
    SELECT a.*, u.username as author_name
    FROM articles a JOIN users u ON a.author_id = u.id
    WHERE a.id = ?
  `).get(req.params.id);
  if (!article) return res.status(404).json({ error: '記事が見つかりません' });

  const isFree = article.price === 0;
  const isAuthor = req.session.userId === article.author_id;
  let hasPurchased = false;
  if (req.session.userId) {
    hasPurchased = !!db.prepare('SELECT 1 FROM purchases WHERE user_id = ? AND article_id = ?')
      .get(req.session.userId, article.id);
  }

  const canRead = isFree || isAuthor || hasPurchased;
  res.json({
    ...article,
    body: canRead ? article.body : null,
    canRead,
    hasPurchased,
    isAuthor
  });
});

// 記事投稿
app.post('/api/articles', requireAuth, (req, res) => {
  const { title, body, preview, price } = req.body;
  if (!title || !body || !preview) return res.status(400).json({ error: 'タイトル・本文・プレビューは必須です' });
  const priceInt = parseInt(price) || 0;
  if (priceInt < 0) return res.status(400).json({ error: '価格は0以上を指定してください' });
  const id = uuidv4();
  db.prepare('INSERT INTO articles (id, author_id, title, body, preview, price) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, req.session.userId, title, body, preview, priceInt);
  res.json({ ok: true, id });
});

// 記事編集
app.put('/api/articles/:id', requireAuth, (req, res) => {
  const article = db.prepare('SELECT * FROM articles WHERE id = ?').get(req.params.id);
  if (!article) return res.status(404).json({ error: '記事が見つかりません' });
  if (article.author_id !== req.session.userId) return res.status(403).json({ error: '編集権限がありません' });
  const { title, body, preview, price } = req.body;
  db.prepare('UPDATE articles SET title=?, body=?, preview=?, price=? WHERE id=?')
    .run(title || article.title, body || article.body, preview || article.preview, parseInt(price) ?? article.price, article.id);
  res.json({ ok: true });
});

// 記事削除
app.delete('/api/articles/:id', requireAuth, (req, res) => {
  const article = db.prepare('SELECT * FROM articles WHERE id = ?').get(req.params.id);
  if (!article) return res.status(404).json({ error: '記事が見つかりません' });
  if (article.author_id !== req.session.userId) return res.status(403).json({ error: '削除権限がありません' });
  db.prepare('DELETE FROM articles WHERE id = ?').run(article.id);
  res.json({ ok: true });
});

// ============ 購入 API ============

// 記事を購入
app.post('/api/articles/:id/purchase', requireAuth, (req, res) => {
  const article = db.prepare('SELECT * FROM articles WHERE id = ?').get(req.params.id);
  if (!article) return res.status(404).json({ error: '記事が見つかりません' });
  if (article.price === 0) return res.status(400).json({ error: '無料記事は購入不要です' });
  if (article.author_id === req.session.userId) return res.status(400).json({ error: '自分の記事は購入できません' });

  const alreadyPurchased = db.prepare('SELECT 1 FROM purchases WHERE user_id = ? AND article_id = ?')
    .get(req.session.userId, article.id);
  if (alreadyPurchased) return res.status(400).json({ error: '既に購入済みです' });

  const buyer = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId);
  if (buyer.balance < article.price) return res.status(400).json({ error: '残高が不足しています' });

  // トランザクションで購入処理
  const purchase = db.transaction(() => {
    db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(article.price, buyer.id);
    db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(article.price, article.author_id);
    db.prepare('INSERT INTO purchases (id, user_id, article_id, amount) VALUES (?, ?, ?, ?)')
      .run(uuidv4(), buyer.id, article.id, article.price);
  });
  purchase();

  const updatedBuyer = db.prepare('SELECT balance FROM users WHERE id = ?').get(req.session.userId);
  res.json({ ok: true, newBalance: updatedBuyer.balance });
});

// 購入済み記事一覧
app.get('/api/purchases', requireAuth, (req, res) => {
  const purchases = db.prepare(`
    SELECT a.id, a.title, a.preview, a.price, a.created_at,
           u.username as author_name, p.purchased_at
    FROM purchases p
    JOIN articles a ON p.article_id = a.id
    JOIN users u ON a.author_id = u.id
    WHERE p.user_id = ?
    ORDER BY p.purchased_at DESC
  `).all(req.session.userId);
  res.json(purchases);
});

// 自分の投稿記事一覧
app.get('/api/my-articles', requireAuth, (req, res) => {
  const articles = db.prepare(`
    SELECT a.id, a.title, a.preview, a.price, a.created_at,
           (SELECT COUNT(*) FROM purchases WHERE article_id = a.id) as purchase_count
    FROM articles a
    WHERE a.author_id = ?
    ORDER BY a.created_at DESC
  `).all(req.session.userId);
  res.json(articles);
});

// ============ 統計ダッシュボード API ============

// テーブルが存在しない場合に備えて作成
db.exec(`
  CREATE TABLE IF NOT EXISTS stats_daily (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    metric TEXT NOT NULL,
    value REAL NOT NULL,
    source_file TEXT,
    imported_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(date, metric)
  );
  CREATE TABLE IF NOT EXISTS stats_articles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    article_title TEXT NOT NULL,
    article_url TEXT,
    date TEXT NOT NULL,
    views INTEGER DEFAULT 0,
    likes INTEGER DEFAULT 0,
    comments INTEGER DEFAULT 0,
    sales INTEGER DEFAULT 0,
    revenue INTEGER DEFAULT 0,
    source_file TEXT,
    imported_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(article_title, date)
  );
  CREATE TABLE IF NOT EXISTS import_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    rows_imported INTEGER,
    imported_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// 統計サマリー (直近30日 + 全期間合計)
app.get('/api/stats/summary', (req, res) => {
  const metrics = db.prepare(`
    SELECT metric,
           SUM(value) as total,
           MAX(value) as max_day,
           AVG(value) as avg_day,
           MAX(date)  as latest_date
    FROM stats_daily
    GROUP BY metric
  `).all();

  const daily = db.prepare(`
    SELECT date, metric, value
    FROM stats_daily
    ORDER BY date DESC
    LIMIT 90
  `).all();

  const topArticles = db.prepare(`
    SELECT article_title, article_url,
           SUM(views) as total_views,
           SUM(likes) as total_likes,
           SUM(sales) as total_sales,
           SUM(revenue) as total_revenue
    FROM stats_articles
    GROUP BY article_title
    ORDER BY total_views DESC
    LIMIT 20
  `).all();

  const lastImport = db.prepare(`
    SELECT filename, rows_imported, imported_at
    FROM import_log
    ORDER BY imported_at DESC
    LIMIT 5
  `).all();

  res.json({ metrics, daily, topArticles, lastImport });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
