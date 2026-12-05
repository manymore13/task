#!/usr/bin/env node
/**
 * 独立零依赖脚本：拉取 aihot.news 的 Codex / Antigravity 重置监控数据，
 * 并使用该卡片专属的 Data Token（wcd_...）直接推送到服务端更新 data.json。
 *
 * 特点：
 *   - 仅依赖 Node.js 18+，可单独复制到任意电脑 / 服务器 / GitHub Actions 运行，无需本仓库或 npm install。
 *   - 使用单卡 Data Token（Authorization: Bearer wcd_...），免微信登录、长期有效、仅限读写本卡数据。
 *
 * 用法：
 *   # 方式 1：环境变量（推荐，按全局 + 任务前缀分类）
 *   CARD_API_BASE=https://your-domain.example CARD_AI_RESET_ID=card_你的卡片ID CARD_AI_RESET_TOKEN=wcd_你的密钥 node push-resets.mjs
 *
 *   # 方式 2：命令行参数
 *   node push-resets.mjs --token wcd_你的密钥 --card card_你的卡片ID --api https://your-domain.example
 *
 *   # 仅拉取转换并预览，不推送
 *   node push-resets.mjs --dry-run
 *
 * 环境变量（支持全局共享 + 单任务专属前缀）：
 *   [全局共享]
 *     CARD_API_BASE           服务端域名（所有卡片任务共用）
 *   [本任务专属：AI_RESET]
 *     CARD_AI_RESET_ID        目标卡片 ID（兼容 CARD_ID）
 *     CARD_AI_RESET_TOKEN     单卡专属密钥 wcd_...（兼容 CARD_DATA_TOKEN）
 *     CARD_AI_RESET_API_BASE  可选：单独覆盖本任务的服务端域名（不配则用全局 CARD_API_BASE）
 */
import dns from 'node:dns';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Windows / 部分网络环境下优先走 IPv4，避免 Cloudflare IPv6 握手超时
if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

const AIHOT_BASE = 'https://aihot.news/api/v1';
const FULL_HISTORY_TTL_MS = 10 * 60 * 1000;

function parseArgs(argv) {
  const opts = {
    token: process.env.CARD_AI_RESET_TOKEN || process.env.CARD_DATA_TOKEN || '',
    cardId: process.env.CARD_AI_RESET_ID || process.env.CARD_ID || '',
    apiBase: process.env.CARD_AI_RESET_API_BASE || process.env.CARD_API_BASE || '',
    cacheDir: process.env.AIHOT_CACHE_DIR || path.join(os.tmpdir(), 'aihot-resets-cache'),
    out: '',
    dryRun: false,
    forceFull: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--token' || a === '-t') opts.token = argv[++i] || '';
    else if (a === '--card' || a === '-c') opts.cardId = argv[++i] || '';
    else if (a === '--api') opts.apiBase = argv[++i] || '';
    else if (a === '--cache-dir') opts.cacheDir = argv[++i] || opts.cacheDir;
    else if (a === '--out' || a === '-o') opts.out = argv[++i] || '';
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--force-full') opts.forceFull = true;
    else if (a === '--help' || a === '-h') opts.help = true;
  }
  return opts;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toBjParts(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const bj = new Date(d.getTime() + 8 * 3600_000);
  return {
    y: bj.getUTCFullYear(),
    m: bj.getUTCMonth() + 1,
    d: bj.getUTCDate(),
    dateStr: `${bj.getUTCFullYear()}-${pad2(bj.getUTCMonth() + 1)}-${pad2(bj.getUTCDate())}`,
    shortDate: `${bj.getUTCMonth() + 1}月${bj.getUTCDate()}日`,
    shortTime: `${bj.getUTCMonth() + 1}/${bj.getUTCDate()} ${pad2(bj.getUTCHours())}:${pad2(bj.getUTCMinutes())}`,
    ms: d.getTime(),
  };
}

function eventDateStr(ev) {
  if (typeof ev.occurredOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ev.occurredOn)) {
    return ev.occurredOn;
  }
  const iso = ev.confirmedAt || ev.schedule?.from || ev.updatedAt || ev.createdAt;
  const p = toBjParts(iso);
  return p ? p.dateStr : '';
}

function eventMs(ev) {
  const iso = ev.confirmedAt || ev.schedule?.from || ev.updatedAt || ev.createdAt;
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.getTime() : 0;
}

function formatScope(ev) {
  const p = ev.presentation || {};
  const parts = [];
  if (p.audienceZh) parts.push(p.audienceZh);
  if (p.productsZh) parts.push(p.productsZh);
  if (parts.length) return parts.join(' · ');
  if (ev.scope && String(ev.scope).trim()) return String(ev.scope).trim();
  if (p.scopeLabel && String(p.scopeLabel).trim()) return String(p.scopeLabel).trim();
  return '未说明适用范围';
}

function buildMonthGrid(year, month, todayStr, eventsByDate) {
  const firstDay = new Date(Date.UTC(year, month - 1, 1));
  const startOffset = (firstDay.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

  const days = [];
  for (let i = 0; i < totalCells; i += 1) {
    const dt = new Date(Date.UTC(year, month - 1, 1 - startOffset + i));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    const dateStr = `${y}-${pad2(m)}-${pad2(d)}`;
    const inMonth = m === month && y === year;
    const list = eventsByDate.get(dateStr) || [];

    let kind = 'none';
    let badge = '';
    if (list.length > 0) {
      const hasReset = list.some((e) => e.type === 'direct_reset');
      const hasCredit = list.some((e) => e.type === 'reset_credit');
      const isInferred = list.every((e) => e.presentation?.timeInferred || e.status === 'announced');
      if (hasReset) {
        kind = isInferred ? 'inferred' : 'reset';
        badge = '重置';
      } else if (hasCredit) {
        kind = isInferred ? 'inferred' : 'credit';
        badge = '发卡';
      } else {
        kind = 'reset';
        badge = '记录';
      }
    }

    days.push({
      date: dateStr,
      day: String(d),
      inMonth,
      isToday: dateStr === todayStr,
      kind,
      badge,
      hasEvent: list.length > 0,
    });
  }
  return days;
}

function summarizeProduct(raw, meta) {
  const todayStr = typeof raw.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.today)
    ? raw.today
    : toBjParts(new Date().toISOString()).dateStr;
  const [year, month] = todayStr.split('-').map(Number);
  const nowMs = raw.checkedAt ? new Date(raw.checkedAt).getTime() : Date.now();
  const cutoff90d = nowMs - 90 * 86400_000;

  const events = Array.isArray(raw.events) ? raw.events.slice() : [];
  events.sort((a, b) => eventMs(b) - eventMs(a));

  const recent90 = events.filter((e) => eventMs(e) >= cutoff90d);
  const resets90 = recent90.filter((e) => e.type === 'direct_reset');
  const credits90 = recent90.filter((e) => e.type === 'reset_credit');

  const resetDates = [...new Set(resets90.map(eventDateStr).filter(Boolean))].sort();
  let typicalInterval = '暂无';
  if (resetDates.length >= 2) {
    const gaps = [];
    for (let i = 1; i < resetDates.length; i += 1) {
      const a = new Date(`${resetDates[i - 1]}T00:00:00Z`).getTime();
      const b = new Date(`${resetDates[i]}T00:00:00Z`).getTime();
      const diff = Math.round((b - a) / 86400_000);
      if (diff > 0) gaps.push(diff);
    }
    if (gaps.length) {
      gaps.sort((a, b) => a - b);
      typicalInterval = `${gaps[Math.floor(gaps.length / 2)]} 天`;
    }
  }

  const pendingEvent = (Number(raw.monitor?.pendingCount || 0) > 0)
    ? events.find((e) => e.status === 'announced' && eventMs(e) >= nowMs - 48 * 3600_000)
    : null;
  const latestReset = events.find((e) => e.type === 'direct_reset' && e.status === 'confirmed') || events[0] || null;
  const latestEvent = pendingEvent || latestReset;
  const latestParts = latestReset ? toBjParts(latestReset.confirmedAt || latestReset.updatedAt || latestReset.createdAt) : null;

  const latestPostRaw = (latestEvent && Array.isArray(latestEvent.posts) && latestEvent.posts[0])
    || (Array.isArray(raw.activities) && raw.activities[0])
    || null;
  const latestPostTime = latestPostRaw ? toBjParts(latestPostRaw.publishedAt) : null;

  const eventsByDate = new Map();
  let monthResetCount = 0;
  let monthCreditCount = 0;
  const monthPrefix = `${year}-${pad2(month)}-`;

  for (const ev of events) {
    const dStr = eventDateStr(ev);
    if (!dStr) continue;
    if (!eventsByDate.has(dStr)) eventsByDate.set(dStr, []);
    eventsByDate.get(dStr).push(ev);
    if (dStr.startsWith(monthPrefix)) {
      if (ev.type === 'direct_reset') monthResetCount += 1;
      else if (ev.type === 'reset_credit') monthCreditCount += 1;
    }
  }

  const days = buildMonthGrid(year, month, todayStr, eventsByDate);
  const dayDetails = {};
  for (const cell of days) {
    const [, cm, cd] = cell.date.split('-').map(Number);
    const list = eventsByDate.get(cell.date) || [];
    const formattedEvents = list.map((ev) => {
      const p = ev.posts && ev.posts[0];
      const t = toBjParts(ev.confirmedAt || p?.publishedAt || ev.updatedAt || ev.createdAt);
      const statusLabel = ev.status === 'confirmed'
        ? (ev.presentation?.timeInferred ? '时间推算' : '已确认')
        : '待生效预告';
      return {
        id: String(ev.id || ''),
        displayLabel: String(ev.displayLabel || ev.label || '额度重置'),
        statusLabel,
        title: String(ev.title || `${meta.name} ${ev.displayLabel || '重置记录'}`),
        timeLabel: t ? t.shortTime : cell.date,
        scope: formatScope(ev),
        author: p?.author ? `@${p.author}` : '',
        postText: String(p?.text || '').replace(/\s+/g, ' ').trim().slice(0, 160),
        originalText: String(p?.originalText || '').replace(/\s+/g, ' ').trim().slice(0, 160),
        postUrl: String(p?.url || ev.url || ''),
      };
    });

    dayDetails[cell.date] = {
      dateLabel: `${cm}月${cd}日`,
      tag: cell.isToday ? '今天' : (formattedEvents[0]?.displayLabel || (cell.inMonth ? '无记录' : '跨月')),
      hasEvents: formattedEvents.length > 0,
      emptyTitle: '这一天没有记录',
      emptyHint: latestPostTime
        ? `最近一条相关帖子：${latestPostTime.shortTime} · 点日历上有色块标记的日期查看详情。`
        : '暂未收录这一天的重置或发卡记录，点日历上有标记的日期查看。',
      events: formattedEvents,
    };
  }

  const monthParts = [];
  if (monthResetCount > 0) monthParts.push(`额度重置 ${monthResetCount} 次`);
  if (monthCreditCount > 0) monthParts.push(`发重置卡 ${monthCreditCount} 次`);
  const monthSummary = monthParts.length ? `本月 ${monthParts.join(' · ')}` : '本月暂无重置记录';

  const latestInMonth = [...days].reverse().find((c) => c.inMonth && c.hasEvent);
  const latestEventDate = latestInMonth ? latestInMonth.date : todayStr;

  return {
    name: meta.name,
    subtitle: meta.subtitle,
    hasPending: Boolean(pendingEvent),
    statusTag: pendingEvent ? '有待生效重置预告' : '暂无新的待生效预告',
    headline: pendingEvent
      ? `预计重置：${pendingEvent.schedule?.label || '即将生效'}`
      : (latestParts ? `上一次额度重置：${latestParts.shortDate}确认` : '暂无重置确认记录'),
    scopeLine: `适用范围：${latestEvent ? formatScope(latestEvent) : '未说明适用范围'}`,
    noteLine: meta.noteLine,
    latestPost: latestPostRaw
      ? {
          author: latestPostRaw.author ? `@${latestPostRaw.author}` : meta.name,
          stage: String(latestPostRaw.stage || '最新原帖'),
          timeLabel: latestPostTime ? latestPostTime.shortTime : '',
          text: String(latestPostRaw.text || '').replace(/\s+/g, ' ').trim().slice(0, 160),
          originalText: String(latestPostRaw.originalText || '').replace(/\s+/g, ' ').trim().slice(0, 160),
          url: String(latestPostRaw.url || ''),
        }
      : null,
    stats: {
      resets90d: `${resets90.length} 次`,
      credits90d: `${credits90.length} 次`,
      typicalInterval,
      lastResetDate: latestParts ? latestParts.shortDate : '暂无',
    },
    monthSummary,
    latestEventDate,
    calendar: { days },
    dayDetails,
  };
}

async function fetchJsonWithRetry(url, init = {}, retries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(25_000),
      });
      const text = await res.text();
      let body = null;
      try { body = JSON.parse(text); } catch { /* ignore */ }
      if (!res.ok) {
        const msg = body?.error || body?.detail || text.slice(0, 200) || `HTTP ${res.status}`;
        const err = new Error(`${url} -> HTTP ${res.status}: ${msg}`);
        err.status = res.status;
        // 4xx 客户端错误不重试
        if (res.status >= 400 && res.status < 500) throw err;
        throw err;
      }
      return body;
    } catch (err) {
      lastErr = err;
      if (err?.status >= 400 && err?.status < 500) throw err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

function mergeAihotData(base, recent) {
  if (!base) return recent;
  if (!recent) return base;
  const mergeById = (older = [], newer = []) => {
    const map = new Map();
    for (const item of older) {
      if (item && item.id) map.set(String(item.id), item);
    }
    for (const item of newer) {
      if (item && item.id) map.set(String(item.id), item);
    }
    return [...map.values()];
  };
  return {
    ...base,
    ...recent,
    events: mergeById(base.events, recent.events),
    activities: mergeById(base.activities, recent.activities),
  };
}

function readCachedAihot(cacheDir, name) {
  try {
    const file = path.join(cacheDir, `${name}.json`);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.data && typeof parsed.fetchedAt === 'number') return parsed;
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function writeCachedAihot(cacheDir, name, data, isFull) {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const file = path.join(cacheDir, `${name}.json`);
    const prev = readCachedAihot(cacheDir, name);
    const fullFetchedAt = isFull ? Date.now() : (prev?.fullFetchedAt || 0);
    fs.writeFileSync(file, JSON.stringify({ fetchedAt: Date.now(), fullFetchedAt, data }), 'utf8');
  } catch {
    // ignore cache write failure
  }
}

async function fetchAihotResets(name, opts) {
  const headers = { 'accept-encoding': 'gzip, br', accept: 'application/json' };
  const cached = readCachedAihot(opts.cacheDir, name);
  const fullAge = cached?.fullFetchedAt ? (Date.now() - cached.fullFetchedAt) : Infinity;
  const shouldFetchFull = opts.forceFull || fullAge >= FULL_HISTORY_TTL_MS;

  if (shouldFetchFull) {
    try {
      const full = await fetchJsonWithRetry(`${AIHOT_BASE}/${name}`, { headers });
      writeCachedAihot(opts.cacheDir, name, full, true);
      return full;
    } catch (err) {
      if (err?.status !== 429) throw err;
      console.log(`  提示：${name} 完整历史 10 分钟限频中（HTTP 429），自动改拉 /recent 增量合并…`);
    }
  } else {
    console.log(`  提示：${name} 距上次拉取完整历史不足 10 分钟，改拉 /recent 增量合并…`);
  }

  try {
    const recent = await fetchJsonWithRetry(`${AIHOT_BASE}/${name}/recent`, { headers });
    const merged = mergeAihotData(cached?.data || null, recent);
    writeCachedAihot(opts.cacheDir, name, merged, false);
    return merged;
  } catch (err) {
    if (err?.status === 429 && cached?.data) {
      console.log(`  提示：${name}/recent 也在限频中，本次使用本地缓存数据继续推送。`);
      return cached.data;
    }
    throw err;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`AI 额度重置监控 · 独立 JSON 推送脚本（单页 Data Token 授权）

用法：
  CARD_API_BASE=https://your-domain.example CARD_AI_RESET_ID=card_xxx CARD_AI_RESET_TOKEN=wcd_你的密钥 node push-resets.mjs
  node push-resets.mjs --token wcd_你的密钥 --card <cardId> --api <baseUrl> [--out data.json] [--dry-run] [--force-full]
`);
    return;
  }

  if (!opts.dryRun) {
    if (!opts.token.trim()) {
      throw new Error('缺少单卡数据密钥：请通过环境变量 CARD_AI_RESET_TOKEN 或参数 --token 传入（加 --dry-run 可仅本地预览）');
    }
    if (!opts.cardId.trim()) {
      throw new Error('缺少目标卡片 ID：请通过环境变量 CARD_AI_RESET_ID 或参数 --card 传入');
    }
    if (!opts.apiBase.trim()) {
      throw new Error('缺少服务端地址：请通过环境变量 CARD_API_BASE（或 CARD_AI_RESET_API_BASE）或参数 --api 传入');
    }
  }

  console.log('1/2 正在拉取 aihot.news 最新 Codex / Antigravity 重置数据…');
  const [codexRaw, agyRaw] = await Promise.all([
    fetchAihotResets('codex-resets', opts),
    fetchAihotResets('antigravity-resets', opts),
  ]);

  const checkedParts = toBjParts(codexRaw.checkedAt || agyRaw.checkedAt || new Date().toISOString());
  const todayStr = codexRaw.today || agyRaw.today || checkedParts.dateStr;
  const [y, m] = todayStr.split('-').map(Number);

  const payload = {
    today: todayStr,
    monthTitle: `${y} 年 ${m} 月`,
    checkedAtLabel: checkedParts ? checkedParts.shortTime : '',
    monitorStatus: codexRaw.monitor?.status === 'healthy' && agyRaw.monitor?.status === 'healthy'
      ? '监控正常'
      : '部分延迟',
    timezoneLabel: '北京时间 GMT+8',
    codex: summarizeProduct(codexRaw, {
      name: 'Codex',
      subtitle: '追踪 OpenAI 的 Tibo 和 Andrew 公布的 Codex 额度重置与重置卡发放',
      noteLine: '确认时间不代表精确到账时间，不预测尚未宣布的下一次重置。',
    }),
    antigravity: summarizeProduct(agyRaw, {
      name: 'Antigravity',
      subtitle: '追踪 Antigravity (AGY) 官方公布的 Gemini 额度重置与变更公告',
      noteLine: '仅收录官方公开确认的重置公告，点日历查看当月记录与原帖。',
    }),
  };

  console.log(`  日期：${todayStr} · 检查时间：${payload.checkedAtLabel}`);
  console.log(`  Codex：${payload.codex.headline}（${payload.codex.monthSummary}）`);
  console.log(`  Antigravity：${payload.antigravity.headline}（${payload.antigravity.monthSummary}）`);

  if (opts.out) {
    const outPath = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8');
    console.log(`  已写出本地副本：${outPath}`);
  }

  if (opts.dryRun) {
    console.log('已跳过推送（--dry-run）。');
    return;
  }

  const endpoint = `${opts.apiBase.replace(/\/+$/, '')}/api/cards/${encodeURIComponent(opts.cardId)}/data`;
  console.log('2/2 正在推送最新 JSON 数据到服务端…');
  const saved = await fetchJsonWithRetry(endpoint, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json; charset=utf-8',
      authorization: `Bearer ${opts.token.trim()}`,
    },
    body: JSON.stringify({ data: payload }),
  });

  console.log(`推送成功（${saved?.bytes || 0} 字节，updatedAt=${saved?.updatedAt || '-'}），C 端刷新即生效。`);
}

main().catch((err) => {
  console.error(`失败：${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
