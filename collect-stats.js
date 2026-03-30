#!/usr/bin/env node
/**
 * note.com CSV インポーター
 *
 * 使い方:
 *   1. note.com > クリエイターページ > アナリティクス から CSVをダウンロード
 *   2. ダウンロードしたCSVを stats-import/ フォルダに置く
 *   3. node collect-stats.js を実行
 *
 * 対応CSV種別 (ファイル名で自動判別):
 *   - PV/ビュー数 : *view* or *pv*
 *   - いいね数     : *like*
 *   - 売上        : *sales* or *revenue*
 *   - フォロワー   : *follower*
 *   - 記事別       : *article*
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const IMPORT_DIR = path.join(__dirname, 'stats-import');
const DB_PATH = path.join(__dirname, 'note.db');

const db = new Database(DB_PATH);

// stats テーブル初期化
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

// ============ CSV パーサー ============
function parseCSV(content) {
  const lines = content.trim().split('\n').filter(l => l.trim());
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));
  return lines.slice(1).map(line => {
    const values = splitCSVLine(line);
    const obj = {};
    headers.forEach((h, i) => { obj[h] = (values[i] || '').replace(/^"|"$/g, '').trim(); });
    return obj;
  });
}

function splitCSVLine(line) {
  const result = [];
  let current = '';
  let inQuote = false;
  for (const ch of line) {
    if (ch === '"') { inQuote = !inQuote; }
    else if (ch === ',' && !inQuote) { result.push(current); current = ''; }
    else { current += ch; }
  }
  result.push(current);
  return result;
}

// 日付を YYYY-MM-DD に正規化
function normalizeDate(str) {
  if (!str) return null;
  // "2024/01/15" → "2024-01-15"
  const m = str.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (!m) return null;
  return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
}

function toInt(str) {
  if (!str) return 0;
  return parseInt(str.replace(/[,，]/g, '')) || 0;
}

// ============ ファイル種別の判定 ============
function detectType(filename) {
  const lower = filename.toLowerCase();
  if (/view|pv|アクセス|ビュー/.test(lower)) return 'views';
  if (/like|いいね/.test(lower)) return 'likes';
  if (/sales|revenue|売上|収益/.test(lower)) return 'sales';
  if (/follower|フォロワー/.test(lower)) return 'followers';
  if (/article|記事/.test(lower)) return 'articles';
  return 'unknown';
}

// ============ インポート処理 ============
function importViews(rows, filename) {
  const stmt = db.prepare(`
    INSERT INTO stats_daily (date, metric, value, source_file)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(date, metric) DO UPDATE SET value=excluded.value, source_file=excluded.source_file
  `);
  let count = 0;
  for (const row of rows) {
    // 列名の候補: 日付, date, Date, PV, view_count, ページビュー, etc.
    const dateKey = Object.keys(row).find(k => /date|日付|日時/.test(k.toLowerCase()));
    const valKey  = Object.keys(row).find(k => /pv|view|ビュー|アクセス/.test(k.toLowerCase()));
    if (!dateKey || !valKey) continue;
    const date = normalizeDate(row[dateKey]);
    if (!date) continue;
    stmt.run(date, 'views', toInt(row[valKey]), filename);
    count++;
  }
  return count;
}

function importLikes(rows, filename) {
  const stmt = db.prepare(`
    INSERT INTO stats_daily (date, metric, value, source_file)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(date, metric) DO UPDATE SET value=excluded.value, source_file=excluded.source_file
  `);
  let count = 0;
  for (const row of rows) {
    const dateKey = Object.keys(row).find(k => /date|日付|日時/.test(k.toLowerCase()));
    const valKey  = Object.keys(row).find(k => /like|いいね/.test(k.toLowerCase()));
    if (!dateKey || !valKey) continue;
    const date = normalizeDate(row[dateKey]);
    if (!date) continue;
    stmt.run(date, 'likes', toInt(row[valKey]), filename);
    count++;
  }
  return count;
}

function importSales(rows, filename) {
  const stmt = db.prepare(`
    INSERT INTO stats_daily (date, metric, value, source_file)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(date, metric) DO UPDATE SET value=excluded.value, source_file=excluded.source_file
  `);
  let count = 0;
  for (const row of rows) {
    const dateKey    = Object.keys(row).find(k => /date|日付|日時/.test(k.toLowerCase()));
    const countKey   = Object.keys(row).find(k => /count|件数|購入数|sales_count/.test(k.toLowerCase()));
    const revenueKey = Object.keys(row).find(k => /revenue|金額|売上|amount/.test(k.toLowerCase()));
    if (!dateKey) continue;
    const date = normalizeDate(row[dateKey]);
    if (!date) continue;
    if (countKey)   { stmt.run(date, 'sales_count',   toInt(row[countKey]),   filename); count++; }
    if (revenueKey) { stmt.run(date, 'sales_revenue',  toInt(row[revenueKey]), filename); count++; }
  }
  return count;
}

function importFollowers(rows, filename) {
  const stmt = db.prepare(`
    INSERT INTO stats_daily (date, metric, value, source_file)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(date, metric) DO UPDATE SET value=excluded.value, source_file=excluded.source_file
  `);
  let count = 0;
  for (const row of rows) {
    const dateKey = Object.keys(row).find(k => /date|日付|日時/.test(k.toLowerCase()));
    const valKey  = Object.keys(row).find(k => /follower|フォロワー/.test(k.toLowerCase()));
    if (!dateKey || !valKey) continue;
    const date = normalizeDate(row[dateKey]);
    if (!date) continue;
    stmt.run(date, 'followers', toInt(row[valKey]), filename);
    count++;
  }
  return count;
}

function importArticles(rows, filename) {
  const stmt = db.prepare(`
    INSERT INTO stats_articles (article_title, article_url, date, views, likes, comments, sales, revenue, source_file)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(article_title, date) DO UPDATE SET
      views=excluded.views, likes=excluded.likes, comments=excluded.comments,
      sales=excluded.sales, revenue=excluded.revenue, source_file=excluded.source_file
  `);
  let count = 0;
  for (const row of rows) {
    const titleKey   = Object.keys(row).find(k => /title|タイトル|記事名/.test(k.toLowerCase()));
    const urlKey     = Object.keys(row).find(k => /url|リンク/.test(k.toLowerCase()));
    const dateKey    = Object.keys(row).find(k => /date|日付|日時/.test(k.toLowerCase()));
    const viewKey    = Object.keys(row).find(k => /pv|view|ビュー/.test(k.toLowerCase()));
    const likeKey    = Object.keys(row).find(k => /like|いいね/.test(k.toLowerCase()));
    const commentKey = Object.keys(row).find(k => /comment|コメント/.test(k.toLowerCase()));
    const salesKey   = Object.keys(row).find(k => /sales_count|購入数/.test(k.toLowerCase()));
    const revKey     = Object.keys(row).find(k => /revenue|売上/.test(k.toLowerCase()));
    if (!titleKey) continue;
    const date = dateKey ? (normalizeDate(row[dateKey]) || new Date().toISOString().slice(0,10)) : new Date().toISOString().slice(0,10);
    stmt.run(
      row[titleKey] || '',
      urlKey ? row[urlKey] : null,
      date,
      viewKey    ? toInt(row[viewKey])    : 0,
      likeKey    ? toInt(row[likeKey])    : 0,
      commentKey ? toInt(row[commentKey]) : 0,
      salesKey   ? toInt(row[salesKey])   : 0,
      revKey     ? toInt(row[revKey])     : 0,
      filename
    );
    count++;
  }
  return count;
}

// ============ メイン処理 ============
function main() {
  if (!fs.existsSync(IMPORT_DIR)) {
    fs.mkdirSync(IMPORT_DIR, { recursive: true });
    console.log(`📁 stats-import/ フォルダを作成しました`);
    console.log(`   note.com からダウンロードしたCSVをこのフォルダに置いて再実行してください`);
    return;
  }

  const files = fs.readdirSync(IMPORT_DIR).filter(f => f.endsWith('.csv'));
  if (files.length === 0) {
    console.log(`⚠️  stats-import/ にCSVファイルが見つかりません`);
    console.log(`   note.com のアナリティクスページからCSVをダウンロードしてください`);
    return;
  }

  console.log(`📊 note.com 統計データ インポーター`);
  console.log(`   対象ファイル数: ${files.length}\n`);

  let totalImported = 0;
  for (const file of files) {
    const filepath = path.join(IMPORT_DIR, file);
    const content = fs.readFileSync(filepath, 'utf-8');
    const rows = parseCSV(content);
    const type = detectType(file);

    let imported = 0;
    if (type === 'views')     imported = importViews(rows, file);
    else if (type === 'likes')     imported = importLikes(rows, file);
    else if (type === 'sales')     imported = importSales(rows, file);
    else if (type === 'followers') imported = importFollowers(rows, file);
    else if (type === 'articles')  imported = importArticles(rows, file);
    else {
      // 不明な場合は列名から推測して全種別試みる
      imported += importViews(rows, file);
      imported += importLikes(rows, file);
      imported += importSales(rows, file);
      imported += importFollowers(rows, file);
    }

    db.prepare('INSERT INTO import_log (filename, rows_imported) VALUES (?, ?)').run(file, imported);
    console.log(`  ✅ ${file} (${type}) → ${imported} 件インポート`);
    totalImported += imported;
  }

  console.log(`\n合計 ${totalImported} 件のデータをインポートしました`);
  printSummary();
}

function printSummary() {
  console.log('\n========== 最新サマリー ==========');
  const metrics = db.prepare(`
    SELECT metric, MAX(date) as latest_date, value
    FROM stats_daily
    WHERE (metric, date) IN (SELECT metric, MAX(date) FROM stats_daily GROUP BY metric)
    GROUP BY metric
  `).all();

  for (const m of metrics) {
    const label = { views:'PV数', likes:'いいね数', followers:'フォロワー数', sales_count:'販売件数', sales_revenue:'売上(円)' }[m.metric] || m.metric;
    console.log(`  ${label}: ${Number(m.value).toLocaleString()} (${m.latest_date})`);
  }

  const topArticles = db.prepare(`
    SELECT article_title, SUM(views) as total_views, SUM(likes) as total_likes
    FROM stats_articles
    GROUP BY article_title
    ORDER BY total_views DESC
    LIMIT 5
  `).all();

  if (topArticles.length) {
    console.log('\n  --- 人気記事 TOP5 ---');
    topArticles.forEach((a, i) => {
      console.log(`  ${i+1}. ${a.article_title.slice(0,40)} PV:${a.total_views} ♥:${a.total_likes}`);
    });
  }
  console.log('===================================');
}

main();
