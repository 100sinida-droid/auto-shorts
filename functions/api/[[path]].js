// 손품협회 서버 기능 (Cloudflare Pages Functions + D1)
// 필요 설정: Pages 프로젝트 → 설정 → 바인딩 → D1 데이터베이스, 변수 이름 DB
// 관리자 페이지: 환경 변수(Secret) ADMIN_PASSWORD 를 넣으면 /admin 에서 통계를 볼 수 있어요

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS members (vid TEXT PRIMARY KEY, nick TEXT, first_day TEXT, last_day TEXT)`,
  `CREATE TABLE IF NOT EXISTS visits (day TEXT, vid TEXT, PRIMARY KEY (day, vid))`,
  `CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, cat TEXT, nick TEXT, vid TEXT, title TEXT, body TEXT, ip TEXT, created INTEGER, comments INTEGER DEFAULT 0, likes INTEGER DEFAULT 0, views INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS comments (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER, nick TEXT, vid TEXT, body TEXT, ip TEXT, created INTEGER, hidden INTEGER DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS likes (post_id INTEGER, vid TEXT, PRIMARY KEY (post_id, vid))`,
  `CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT, nick TEXT, vid TEXT, body TEXT, ip TEXT, created INTEGER, hidden INTEGER DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS votes (day TEXT, vid TEXT, choice INTEGER, PRIMARY KEY (day, vid))`,
  `CREATE TABLE IF NOT EXISTS scores (vid TEXT PRIMARY KEY, nick TEXT, xp INTEGER, stamps INTEGER, minutes INTEGER, updated INTEGER)`,
  `CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT, ts INTEGER, vid TEXT, type TEXT, target TEXT, extra TEXT, ref TEXT, device TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_events_day ON events (day, type)`,
  `CREATE INDEX IF NOT EXISTS idx_posts_cat ON posts (cat, id)`,
  `CREATE INDEX IF NOT EXISTS idx_chat_room ON chat (room, id)`,
  `CREATE INDEX IF NOT EXISTS idx_comments_post ON comments (post_id, id)`,
];

const CATS = ['자유', '임장후기', '질문', '시세토론', '청약·분양'];
const ROOMS = ['전체', '서울', '경기', '인천'];

// 오늘의 선택: 날짜마다 하나씩 돌아가며 나옵니다
const POLLS = [
  ['내 집 마련, 언제가 좋을까?', ['지금 당장', '1년 안에', '2~3년 뒤', '집은 안 산다']],
  ['신축 소형 vs 구축 대형, 같은 가격이면?', ['신축 소형', '구축 대형']],
  ['역세권 vs 학군지, 하나만 고른다면?', ['역세권', '학군지']],
  ['내년 수도권 아파트값은?', ['오른다', '보합', '내린다']],
  ['전세 vs 월세, 지금 고른다면?', ['전세', '월세', '반전세']],
  ['임장 갈 때 제일 먼저 보는 건?', ['단지 조경', '주변 상권', '역까지 거리', '학교']],
  ['대단지 vs 나홀로 아파트', ['무조건 대단지', '나홀로도 괜찮다']],
  ['고층 vs 저층, 당신의 선택은?', ['20층 이상 고층', '중간층', '1~3층 저층']],
  ['서울 외곽 신축 vs 경기 핵심지 신축', ['서울 외곽', '경기 핵심지']],
  ['청약 vs 매매, 내 집 마련 전략은?', ['청약 존버', '바로 매매', '경매·공매']],
  ['영끌, 어떻게 생각하세요?', ['기회다', '위험하다', '상황에 따라']],
  ['한강뷰에 웃돈 얼마까지?', ['1억 이하', '1~3억', '3억 이상', '굳이?']],
  ['재건축 단지 투자, 해볼 만할까?', ['해볼 만하다', '너무 오래 걸린다']],
  ['직주근접 vs 넓은 평수', ['직주근접', '넓은 평수']],
  ['랜선 임장 vs 발품 임장', ['랜선이 효율적', '무조건 발품', '둘 다']],
];

const BAD = ['시발', '씨발', 'ㅅㅂ', '병신', 'ㅂㅅ', '좆', '개새끼', '느금', '애미', '애비'];

const kstDay = (t = Date.now()) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const err = (msg, status = 400) => json({ error: msg }, status);
const clean = (s, max) => String(s || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
const filter = (s) => BAD.reduce((t, w) => t.split(w).join('♡'.repeat(w.length)), s);

async function ipHash(request) {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip + 'sonpum'));
  return [...new Uint8Array(buf)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha(t) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  ready = true;
}

async function tooFast(db, table, ip, ms) {
  const r = await db.prepare(`SELECT created FROM ${table} WHERE ip = ? ORDER BY id DESC LIMIT 1`).bind(ip).first();
  return r && Date.now() - r.created < ms;
}

export async function onRequest(ctx) {
  const { request, env, params } = ctx;
  const db = env.DB;
  if (!db) return err('D1 데이터베이스(DB)가 연결되지 않았어요', 503);
  await init(db);

  const url = new URL(request.url);
  const path = (params.path || []).join('/');
  const method = request.method;
  const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
  const ip = await ipHash(request);
  const now = Date.now();
  const day = kstDay();
  const adminToken = env.ADMIN_PASSWORD ? await sha(env.ADMIN_PASSWORD + '|sonpum-admin') : null;
  let m0;
  const admin = !!adminToken && (request.headers.get('x-admin') === adminToken);

  // ── 방문·통계
  if (path === 'visit' && method === 'POST') {
    const vid = clean(body.vid, 40), nick = clean(body.nick, 12);
    if (!vid) return err('vid 없음');
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO visits (day, vid) VALUES (?, ?)').bind(day, vid),
      db.prepare('INSERT INTO members (vid, nick, first_day, last_day) VALUES (?, ?, ?, ?) ON CONFLICT(vid) DO UPDATE SET nick = excluded.nick, last_day = excluded.last_day').bind(vid, nick || '익명', day, day),
    ]);
    return json({ ok: true });
  }
  if (path === 'stats') {
    const since = now - 5 * 60e3;
    const [m, tm, tv, tp, tc, on] = await db.batch([
      db.prepare('SELECT COUNT(*) n FROM members'),
      db.prepare('SELECT COUNT(*) n FROM members WHERE first_day = ?').bind(day),
      db.prepare('SELECT COUNT(*) n FROM visits WHERE day = ?').bind(day),
      db.prepare('SELECT COUNT(*) n FROM posts WHERE hidden = 0'),
      db.prepare('SELECT COUNT(*) n FROM chat WHERE created > ?').bind(now - 24 * 3600e3),
      db.prepare('SELECT COUNT(DISTINCT vid) n FROM chat WHERE created > ?').bind(since),
    ]);
    return json({ members: m.results[0].n, todayMembers: tm.results[0].n, todayVisitors: tv.results[0].n,
      posts: tp.results[0].n, chat24h: tc.results[0].n, chatting: on.results[0].n, day });
  }

  // ── 방문·행동 기록 (관리자 통계용)
  if (path === 'track' && method === 'POST') {
    const type = clean(body.type, 20);
    if (!/^[a-z_]+$/.test(type)) return err('type');
    await db.prepare('INSERT INTO events (day, ts, vid, type, target, extra, ref, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(day, now, clean(body.vid, 40), type, clean(body.target, 80), clean(body.extra, 80), clean(body.ref, 80), clean(body.device, 10)).run();
    if (Math.random() < 0.01) await db.prepare('DELETE FROM events WHERE ts < ?').bind(now - 400 * 86400e3).run();
    return json({ ok: true });
  }

  // ── 관리자
  if (path === 'admin/login' && method === 'POST') {
    if (!adminToken) return err('ADMIN_PASSWORD 가 설정되지 않았어요', 503);
    if ((await sha(clean(body.password, 200) + '|sonpum-admin')) !== adminToken) return err('비밀번호가 달라요', 403);
    return json({ token: adminToken });
  }
  if (path === 'admin/stats') {
    if (!admin) return err('권한 없음', 403);
    const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days') || 7)));
    const from = kstDay(now - (days - 1) * 86400e3), yday = kstDay(now - 86400e3);
    const q = (sql, ...a) => db.prepare(sql).bind(...a);
    const top = (type, n = 15, col = 'target') => q(`SELECT ${col} k, COUNT(*) n FROM events WHERE day >= ? AND type = ? AND ${col} != '' GROUP BY ${col} ORDER BY n DESC LIMIT ${n}`, from, type);
    const r = await db.batch([
      q(`SELECT COUNT(DISTINCT vid) v, SUM(type='view') pv FROM events WHERE day = ?`, day),
      q(`SELECT COUNT(DISTINCT vid) v, SUM(type='view') pv FROM events WHERE day = ?`, yday),
      q(`SELECT day, COUNT(DISTINCT vid) v, SUM(type='view') pv, SUM(type='play') play, SUM(type='game') game, SUM(type='cx') cx FROM events WHERE day >= ? GROUP BY day ORDER BY day`, from),
      top('cx'), top('play'), top('view'), top('game'), top('search'),
      q(`SELECT ref k, COUNT(DISTINCT vid) n FROM events WHERE day >= ? AND type = 'visit' GROUP BY ref ORDER BY n DESC LIMIT 12`, from),
      q(`SELECT device k, COUNT(DISTINCT vid) n FROM events WHERE day >= ? AND type = 'visit' GROUP BY device ORDER BY n DESC`, from),
      q(`SELECT CAST(((ts / 3600000) + 9) % 24 AS INTEGER) h, COUNT(*) n FROM events WHERE day >= ? AND type = 'view' GROUP BY h ORDER BY h`, from),
      q(`SELECT ts, type, target, extra FROM events ORDER BY id DESC LIMIT 40`),
      q(`SELECT COUNT(*) n FROM members`),
      q(`SELECT COUNT(*) n FROM members WHERE first_day >= ?`, from),
      q(`SELECT (SELECT COUNT(*) FROM posts WHERE created >= ?) posts, (SELECT COUNT(*) FROM comments WHERE created >= ?) comments, (SELECT COUNT(*) FROM chat WHERE created >= ?) chat, (SELECT COUNT(*) FROM votes WHERE day >= ?) votes`, Date.parse(from + 'T00:00:00+09:00'), Date.parse(from + 'T00:00:00+09:00'), Date.parse(from + 'T00:00:00+09:00'), from),
      q(`SELECT id, cat, nick, title, created, comments, hidden FROM posts ORDER BY id DESC LIMIT 15`),
      q(`SELECT id, room, nick, body, created, hidden FROM chat ORDER BY id DESC LIMIT 20`),
    ]);
    const rows = (i) => r[i].results;
    return json({
      days, from, today: { ...rows(0)[0] }, yesterday: { ...rows(1)[0] }, daily: rows(2),
      topCx: rows(3), topVideos: rows(4), topViews: rows(5), games: rows(6), searches: rows(7),
      refs: rows(8), devices: rows(9), hours: rows(10), recent: rows(11),
      members: rows(12)[0].n, newMembers: rows(13)[0].n, community: rows(14)[0],
      posts: rows(15), chats: rows(16),
    });
  }
  m0 = path.match(/^admin\/(posts|chat)\/(\d+)\/(hide|show)$/);
  if (m0 && method === 'POST') {
    if (!admin) return err('권한 없음', 403);
    await db.prepare(`UPDATE ${m0[1]} SET hidden = ? WHERE id = ?`).bind(m0[3] === 'hide' ? 1 : 0, Number(m0[2])).run();
    return json({ ok: true });
  }

  // ── 명예의 전당 (점수는 이용자 브라우저가 보내는 값이라 참고용)
  if (path === 'score' && method === 'POST') {
    const vid = clean(body.vid, 40); if (!vid) return err('vid 없음');
    const xp = Math.min(1e6, Math.max(0, Math.floor(Number(body.xp) || 0)));
    const st = Math.min(5000, Math.max(0, Math.floor(Number(body.stamps) || 0)));
    const mi = Math.min(1e5, Math.max(0, Math.floor(Number(body.minutes) || 0)));
    await db.prepare('INSERT INTO scores (vid, nick, xp, stamps, minutes, updated) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(vid) DO UPDATE SET nick = excluded.nick, xp = excluded.xp, stamps = excluded.stamps, minutes = excluded.minutes, updated = excluded.updated')
      .bind(vid, clean(body.nick, 12) || '익명', xp, st, mi, now).run();
    return json({ ok: true });
  }
  if (path === 'ranking') {
    const by = { xp: 'xp', stamps: 'stamps', minutes: 'minutes' }[url.searchParams.get('by')] || 'xp';
    const rows = (await db.prepare(`SELECT vid, nick, xp, stamps, minutes FROM scores ORDER BY ${by} DESC, updated ASC LIMIT 50`).all()).results;
    const vid = clean(url.searchParams.get('vid'), 40);
    let me = null;
    if (vid) { const mine = await db.prepare('SELECT xp, stamps, minutes FROM scores WHERE vid = ?').bind(vid).first();
      if (mine) { const r = await db.prepare(`SELECT COUNT(*) n FROM scores WHERE ${by} > ?`).bind(mine[by]).first(); me = { rank: r.n + 1, ...mine }; } }
    return json({ rows: rows.map((r) => ({ ...r, me: r.vid === vid, vid: undefined })), me });
  }

  // ── 오늘의 선택
  if (path === 'poll') {
    const idx = Math.floor(Date.parse(day) / 86400e3) % POLLS.length;
    const [q, opts] = POLLS[idx];
    if (method === 'POST') {
      const vid = clean(body.vid, 40), c = Number(body.choice);
      if (!vid || !(c >= 0 && c < opts.length)) return err('잘못된 선택');
      await db.prepare('INSERT OR IGNORE INTO votes (day, vid, choice) VALUES (?, ?, ?)').bind(day, vid, c).run();
    }
    const vid = clean(url.searchParams.get('vid') || body.vid, 40);
    const rows = (await db.prepare('SELECT choice, COUNT(*) n FROM votes WHERE day = ? GROUP BY choice').bind(day).all()).results;
    const mine = vid ? await db.prepare('SELECT choice FROM votes WHERE day = ? AND vid = ?').bind(day, vid).first() : null;
    const counts = opts.map((_, i) => (rows.find((r) => r.choice === i) || { n: 0 }).n);
    return json({ day, question: q, options: opts, counts, mine: mine ? mine.choice : null });
  }

  // ── 라운지 게시판
  if (path === 'posts' && method === 'GET') {
    const cat = url.searchParams.get('cat');
    const page = Math.max(0, Number(url.searchParams.get('page') || 0));
    const q = cat && CATS.includes(cat)
      ? db.prepare('SELECT id, cat, nick, title, created, comments, likes, views FROM posts WHERE hidden = 0 AND cat = ? ORDER BY id DESC LIMIT 20 OFFSET ?').bind(cat, page * 20)
      : db.prepare('SELECT id, cat, nick, title, created, comments, likes, views FROM posts WHERE hidden = 0 ORDER BY id DESC LIMIT 20 OFFSET ?').bind(page * 20);
    return json({ posts: (await q.all()).results, cats: CATS });
  }
  if (path === 'posts' && method === 'POST') {
    const nick = clean(body.nick, 12) || '익명', cat = CATS.includes(body.cat) ? body.cat : '자유';
    const title = filter(clean(body.title, 60)), text = filter(clean(body.body, 3000));
    if (title.length < 2 || text.length < 2) return err('제목과 내용을 2자 이상 써 주세요');
    if (await tooFast(db, 'posts', ip, 60e3)) return err('글은 1분에 한 번만 쓸 수 있어요', 429);
    const r = await db.prepare('INSERT INTO posts (cat, nick, vid, title, body, ip, created) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(cat, nick, clean(body.vid, 40), title, text, ip, now).run();
    return json({ ok: true, id: r.meta.last_row_id });
  }
  let m = path.match(/^posts\/(\d+)$/);
  if (m && method === 'GET') {
    const id = Number(m[1]);
    await db.prepare('UPDATE posts SET views = views + 1 WHERE id = ?').bind(id).run();
    const post = await db.prepare('SELECT id, cat, nick, title, body, created, comments, likes, views FROM posts WHERE id = ? AND hidden = 0').bind(id).first();
    if (!post) return err('없는 글이에요', 404);
    const comments = (await db.prepare('SELECT id, nick, body, created FROM comments WHERE post_id = ? AND hidden = 0 ORDER BY id').bind(id).all()).results;
    return json({ post, comments });
  }
  if (m && method === 'DELETE') {
    if (!admin) return err('권한 없음', 403);
    await db.prepare('UPDATE posts SET hidden = 1 WHERE id = ?').bind(Number(m[1])).run();
    return json({ ok: true });
  }
  m = path.match(/^posts\/(\d+)\/comments$/);
  if (m && method === 'POST') {
    const id = Number(m[1]), text = filter(clean(body.body, 500));
    if (text.length < 1) return err('댓글을 써 주세요');
    if (await tooFast(db, 'comments', ip, 10e3)) return err('댓글은 10초에 한 번만 쓸 수 있어요', 429);
    await db.batch([
      db.prepare('INSERT INTO comments (post_id, nick, vid, body, ip, created) VALUES (?, ?, ?, ?, ?, ?)').bind(id, clean(body.nick, 12) || '익명', clean(body.vid, 40), text, ip, now),
      db.prepare('UPDATE posts SET comments = comments + 1 WHERE id = ?').bind(id),
    ]);
    return json({ ok: true });
  }
  m = path.match(/^posts\/(\d+)\/like$/);
  if (m && method === 'POST') {
    const id = Number(m[1]), vid = clean(body.vid, 40);
    if (!vid) return err('vid 없음');
    const r = await db.prepare('INSERT OR IGNORE INTO likes (post_id, vid) VALUES (?, ?)').bind(id, vid).run();
    if (r.meta.changes) await db.prepare('UPDATE posts SET likes = likes + 1 WHERE id = ?').bind(id).run();
    return json({ ok: true });
  }

  // ── 실시간 채팅 (짧은 주기로 새 메시지를 가져가는 방식)
  if (path === 'chat' && method === 'GET') {
    const room = ROOMS.includes(url.searchParams.get('room')) ? url.searchParams.get('room') : '전체';
    const after = Number(url.searchParams.get('after') || 0);
    const rows = after
      ? (await db.prepare('SELECT id, nick, vid, body, created FROM chat WHERE room = ? AND hidden = 0 AND id > ? ORDER BY id LIMIT 100').bind(room, after).all()).results
      : (await db.prepare('SELECT * FROM (SELECT id, nick, vid, body, created FROM chat WHERE room = ? AND hidden = 0 ORDER BY id DESC LIMIT 50) ORDER BY id').bind(room).all()).results;
    const on = await db.prepare('SELECT COUNT(DISTINCT vid) n FROM chat WHERE room = ? AND created > ?').bind(room, now - 5 * 60e3).first();
    return json({ messages: rows.map((r) => ({ ...r, vid: (r.vid || '').slice(0, 6) })), rooms: ROOMS, chatting: on.n });
  }
  if (path === 'chat' && method === 'POST') {
    const room = ROOMS.includes(body.room) ? body.room : '전체';
    const text = filter(clean(body.body, 200));
    if (!text) return err('메시지를 써 주세요');
    if (await tooFast(db, 'chat', ip, 2000)) return err('조금 천천히 보내 주세요', 429);
    await db.prepare('INSERT INTO chat (room, nick, vid, body, ip, created) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(room, clean(body.nick, 12) || '익명', clean(body.vid, 40), text, ip, now).run();
    return json({ ok: true });
  }
  m = path.match(/^chat\/(\d+)$/);
  if (m && method === 'DELETE') {
    if (!admin) return err('권한 없음', 403);
    await db.prepare('UPDATE chat SET hidden = 1 WHERE id = ?').bind(Number(m[1])).run();
    return json({ ok: true });
  }

  return err('없는 주소예요', 404);
}
