// ============================================================
//   play.js – music player (.play / .ytmp3 / .playdoc)
//   search YouTube Music -> XCASPER MP3 -> fallback download APIs -> send audio
//   -> then the bot replies with a smart card.
//   Backups: ytdl-core, then yt-dlp. Never substitute a 30s preview for a full track.
// ============================================================
'use strict';
const axios = require('axios');
const fs = require('fs');
const os = require('os');
const path = require('path');
const settings = {}; // BAYMAX MD reads MUSIC_APIS from the environment
const formatWhatsAppReply = (text, { title } = {}) => (title ? `*${String(title).toUpperCase()}*
` : '') + text;
const logError = (scope, message) => console.error(`[${scope}]`, message);
const XCASPER_YTM = 'https://ytm.xcasper.space';

// {url} = encoded YouTube link. Add your own: MUSIC_APIS="https://host/api?url={url},..."
const APIS = []; // dead public APIs removed 2026-12-30; MUSIC_APIS env extras only
const apiList = () => [
  ...String(process.env.MUSIC_APIS || settings.MUSIC_APIS || '').split(',').map((x) => x.trim()).filter(Boolean),
  ...APIS,
];

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36',
  Accept: '*/*',
};
const MAX = 200 * 1024 * 1024;
const YT_ID_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|music\.youtube\.com\/watch\?v=)([A-Za-z0-9_-]{11})/i;
const videoIdFrom = (value) => {
  const raw = String(value || '').trim();
  return raw.match(YT_ID_RE)?.[1] || (/^[A-Za-z0-9_-]{11}$/.test(raw) ? raw : '');
};

const safeName = (s) => String(s || 'music').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 80) || 'music';
const fmtViews = (n) => {
  n = Number(n);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
};

// Real audio starts with ID3 / an MPEG frame / ftyp (m4a) / OggS / RIFF / EBML.
function sniffAudio(buf) {
  if (!buf || buf.length < 12) return null;
  const h = buf.subarray(0, 12);
  if (h.subarray(0, 3).toString('latin1') === 'ID3') return 'audio/mpeg';
  if (h[0] === 0xFF && (h[1] & 0xE0) === 0xE0) return 'audio/mpeg';
  if (h.subarray(4, 8).toString('latin1') === 'ftyp') return 'audio/mp4';
  if (h.subarray(0, 4).toString('latin1') === 'OggS') return 'audio/ogg';
  if (h.subarray(0, 4).toString('latin1') === 'RIFF') return 'audio/wav';
  if (h[0] === 0x1A && h[1] === 0x45) return 'audio/webm';
  return null;
}

// Find the audio link inside any JSON shape. Scores every link so a thumbnail
// or the YouTube page itself is never picked instead of the real file.
function bestAudioLink(root) {
  const found = [];
  const walk = (node, key, depth) => {
    if (depth > 6 || node == null) return;
    if (typeof node === 'string') {
      if (!/^https?:\/\//i.test(node)) return;
      if (/(?:youtube\.com|youtu\.be|ytimg\.com|ggpht\.com)(?!.*\.(?:mp3|m4a|webm))/i.test(node) && !/googlevideo/i.test(node)) return;
      if (/\.(?:jpe?g|png|webp|gif|svg)(?:\?|$)/i.test(node)) return;
      let score = 0;
      if (/\.(?:mp3|m4a|opus|ogg|webm|wav)(?:\?|$)/i.test(node)) score += 5;
      if (/download|dl|mp3|audio|dlink|file/i.test(key)) score += 3;
      if (/mp3|audio|download|dl\./i.test(node)) score += 1;
      if (/thumb|image|cover|poster|icon/i.test(key)) score -= 6;
      found.push({ url: node, score });
      return;
    }
    if (Array.isArray(node)) { node.forEach((x) => walk(x, key, depth + 1)); return; }
    if (typeof node === 'object') for (const [k, v] of Object.entries(node)) walk(v, k, depth + 1);
  };
  walk(root, '', 0);
  found.sort((a, b) => b.score - a.score);
  return found[0] && found[0].score > -1 ? found[0].url : '';
}
const pickTitle = (j) => {
  const d = (j && (j.result || j.data || j.download)) || j || {};
  return String(d.title || j?.title || '').trim();
};
async function xcasperMusicSearch(query, limit = 10) {
  const { data } = await axios.get(`${XCASPER_YTM}/api/search?q=${encodeURIComponent(query)}`, {
    timeout: 15000, headers: HEADERS,
  });
  const rows = (Array.isArray(data?.results) ? data.results : [])
    .filter((item) => item?.videoId && ['song', 'video'].includes(String(item.type || '').toLowerCase()))
    .slice(0, limit);
  if (!rows.length) throw new Error('XCASPER Music returned no playable tracks');
  return rows;
}
async function fromXcasperMusic(videoUrl, errors) {
  const id = videoIdFrom(videoUrl);
  if (!id) return null;
  try {
    const res = await axios.get(`${XCASPER_YTM}/api/download/${encodeURIComponent(id)}`, {
      responseType: 'arraybuffer', timeout: 45000, headers: HEADERS,
      maxContentLength: MAX, maxBodyLength: MAX,
    });
    const buf = Buffer.from(res.data);
    const mime = sniffAudio(buf);
    if (buf.length < 100 * 1024 || !mime) throw new Error('XCASPER returned no valid audio');
    return { buf, mime, title: '' };
  } catch (e) {
    errors.push(`ytm.xcasper.space: ${e.message}`);
    return null;
  }
}


async function fromInvidious(videoUrl, errors) {
  const id = videoIdFrom(videoUrl); if (!id) return null;
  try {
    const res = await axios.get(`https://yt.chocolatemoo53.com/latest_version?id=${id}&itag=140&local=true`, {timeout:30000,headers:HEADERS,responseType:'arraybuffer',maxContentLength:MAX,maxBodyLength:MAX});
    const buf=Buffer.from(res.data), mime=sniffAudio(buf);
    if (buf.length<100*1024||!mime) throw new Error('no valid audio');
    return {buf,mime,title:'',source:'invidious'};
  } catch(e){errors.push(`invidious: ${e.message}`);return null;}
}
let lastQuery='';
async function fromSaavn(videoUrl, errors) {
  if (!lastQuery) return null;
  try {
    const {data}=await axios.get(`https://saavnx.vercel.app/api/search/songs?query=${encodeURIComponent(lastQuery)}&page=0&limit=5`,{timeout:12000,headers:HEADERS});
    const rows=data?.data?.results||[];
    const q=lastQuery.toLowerCase();
    const hit=rows.find(r=>{const name=String(r.name||'').toLowerCase();const dur=Number(r.duration||0);return dur>=60 && q.split(/\s+/).filter(w=>w.length>2).some(w=>name.includes(w));})||rows[0];
    const urls=hit?.downloadUrl||[]; const pick=urls.find(u=>String(u.quality).includes('160'))||urls[urls.length-1];
    if(!pick?.url) throw new Error('no match');
    const res=await axios.get(pick.url,{timeout:30000,headers:HEADERS,responseType:'arraybuffer',maxContentLength:MAX,maxBodyLength:MAX});
    const buf=Buffer.from(res.data),mime=sniffAudio(buf);
    if(buf.length<100*1024||!mime) throw new Error('no valid audio');
    return {buf,mime,title:hit.name||'',source:'saavn'};
  } catch(e){errors.push(`saavn: ${e.message}`);return null;}
}

async function fetchOne(template, enc) {
  const first = await axios.get(template.replace('{url}', enc), {
    timeout: 12000, headers: HEADERS, responseType: 'arraybuffer', maxContentLength: MAX, maxBodyLength: MAX,
  });
  let buf = Buffer.from(first.data);
  let title = '';
  if (!sniffAudio(buf)) {
    let json;
    try { json = JSON.parse(buf.toString('utf8')); } catch { throw new Error('unreadable reply'); }
    const link = bestAudioLink(json);
    if (!link) throw new Error('no download link');
    title = pickTitle(json);
    const res = await axios.get(link, {
      responseType: 'arraybuffer', timeout: 45000, headers: HEADERS, maxContentLength: MAX, maxBodyLength: MAX,
    });
    buf = Buffer.from(res.data);
  }
  const mime = sniffAudio(buf);
  if (buf.length < 100 * 1024 || !mime) throw new Error('not a valid audio file');
  return { buf, mime, title };
}

// Eight APIs at a time; the first good file wins.
async function fromApis(videoUrl, errors) {
  const enc = encodeURIComponent(videoUrl);
  const list = apiList();
  for (let i = 0; i < list.length; i += list.length) {
    const group = list.slice(i, i + list.length).map((t) => {
      const host = (t.match(/^https?:\/\/([^/]+)/i) || [])[1] || t;
      return fetchOne(t, enc).catch((e) => { errors.push(`${host}: ${e.message}`); throw e; });
    });
    try { return await Promise.any(group); } catch { /* next group */ }
  }
  return null;
}

async function fromYtdl(videoUrl, errors) {
  let ytdl;
  try { ytdl = require('@distube/ytdl-core'); } catch {
    try { ytdl = require('ytdl-core'); } catch { errors.push('ytdl-core: not installed'); return null; }
  }
  try {
    const stream = ytdl(videoUrl, { filter: 'audioonly', quality: 'highestaudio', highWaterMark: 1 << 25 });
    const chunks = []; let size = 0;
    await new Promise((res, rej) => {
      stream.on('data', (c) => { size += c.length; if (size > 80 * 1024 * 1024) { stream.destroy(); rej(new Error('too large')); } else chunks.push(c); });
      stream.on('end', res); stream.on('error', rej);
    });
    const buf = Buffer.concat(chunks); const mime = sniffAudio(buf);
    if (buf.length < 100 * 1024 || !mime) throw new Error('not a valid audio file');
    return { buf, mime, title: '' };
  } catch (e) { errors.push(`ytdl-core: ${e.message}`); return null; }
}

async function fromYtDlp(videoUrl, errors) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talkspar-ytdlp-'));
  try {
    let ff = ''; try { ff = require('ffmpeg-static') || ''; } catch {}
    const args = ['--no-playlist', '-f', 'bestaudio', '-x', '--audio-format', 'mp3', '--audio-quality', '5',
      '-o', path.join(dir, 'song.%(ext)s'), ...(ff ? ['--ffmpeg-location', ff] : []), videoUrl];
    await new Promise((res, rej) => require('child_process').execFile('yt-dlp', args, { timeout: 240000 }, (e) => (e ? rej(e) : res())));
    const file = fs.readdirSync(dir).find((f) => /^song\./.test(f));
    if (!file) throw new Error('no output');
    const buf = fs.readFileSync(path.join(dir, file)); const mime = sniffAudio(buf);
    if (buf.length < 100 * 1024 || !mime) throw new Error('not a valid audio file');
    return { buf, mime, title: '' };
  } catch (e) { errors.push(`yt-dlp: ${e.code === 'ENOENT' ? 'not installed' : e.message}`); return null; }
  finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
}

// Convert m4a / webm / ogg to MP3 so it plays on every phone (needs ffmpeg).
async function toMp3(buf, mime) {
  if (mime === 'audio/mpeg') return { buf, mime };
  let ffmpeg = 'ffmpeg';
  try { ffmpeg = require('ffmpeg-static') || 'ffmpeg'; } catch {}
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talkspar-mp3-'));
  const inFile = path.join(dir, 'in.bin'); const outFile = path.join(dir, 'out.mp3');
  try {
    fs.writeFileSync(inFile, buf);
    await new Promise((res, rej) => require('child_process').execFile(
      ffmpeg, ['-y', '-i', inFile, '-vn', '-codec:a', 'libmp3lame', '-b:a', '128k', outFile],
      { timeout: 180000 }, (e) => (e ? rej(e) : res())));
    const out = fs.readFileSync(outFile);
    if (out.length > 50 * 1024) return { buf: out, mime: 'audio/mpeg' };
  } catch { /* keep the original format */ }
  finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  return { buf, mime };
}

const playCache = new Map();
async function downloadFullAudio(videoUrl) {
  const errors = [];
  const id = videoIdFrom(videoUrl);
  if (id && playCache.has(id)) return playCache.get(id);
  if (videoUrl) {
    // Race every source in parallel: first valid full track wins (fastest).
    const racers = [fromInvidious, fromSaavn, fromApis, fromYtDlp].map((fn) => fn(videoUrl, errors).then((g) => { if (!g) throw new Error('empty'); return g; }));
    try {
      const got = await Promise.any(racers);
      const out = await toMp3(got.buf, got.mime);
      const result = { buf: out.buf, mime: out.mime, title: got.title, source: got.source || '' };
      if (id) { playCache.set(id, result); while (playCache.size > 20) playCache.delete(playCache.keys().next().value); }
      return result;
    } catch {}
    const got = await fromYtDlp(videoUrl, errors);
    if (got) { const out = await toMp3(got.buf, got.mime); return { buf: out.buf, mime: out.mime, title: got.title }; }
  }
  logError('Play', `all full-track audio sources failed -> ${errors.slice(0,8).join(' | ')}`);
  throw new Error('all music sources are busy right now; try again in a minute or use .video');
}

// Kept under its old export name for compatibility with any local callers.
// Preview URLs are intentionally not used: the user asked for the complete track.
async function downloadWithPreviewFallback(videoUrl) {
  return downloadFullAudio(videoUrl);
}

async function resolveTrack(query) {
  lastQuery = String(query||'');
  try { const {data}=await axios.get(`https://yt.chocolatemoo53.com/api/v1/search?q=${encodeURIComponent(query)}&type=video`,{timeout:8000,headers:HEADERS}); const hit=(Array.isArray(data)?data:[]).find(x=>x.videoId); if(hit && !videoIdFrom(query)) return {url:`https://www.youtube.com/watch?v=${hit.videoId}`,title:hit.title||query,artist:hit.author||'',duration:hit.lengthSeconds?`${Math.floor(hit.lengthSeconds/60)}:${String(hit.lengthSeconds%60).padStart(2,'0')}`:'',views:fmtViews(hit.viewCount),thumb:`https://i.ytimg.com/vi/${hit.videoId}/hqdefault.jpg`}; } catch(e){ logError('Play',`invidious search: ${e.message}`); }
  const id = String(query).match(YT_ID_RE)?.[1];
  if (!id) {
    try {
      const hit = (await xcasperMusicSearch(query, 10))[0];
      const artist = Array.isArray(hit.artists) ? hit.artists.map((a) => a?.name).filter(Boolean).join(', ') : '';
      return {
        url: `https://music.youtube.com/watch?v=${hit.videoId}`,
        title: hit.title || 'Unknown title', artist,
        duration: hit.duration || (hit.duration_seconds ? `${Math.floor(hit.duration_seconds / 60)}:${String(hit.duration_seconds % 60).padStart(2, '0')}` : ''),
        views: hit.plays || '', thumb: hit.thumbnail || `https://i.ytimg.com/vi/${hit.videoId}/hqdefault.jpg`,
      };
    } catch (e) { logError('Play', `ytm search: ${e.message}`); }
  }
  const yts = require('yt-search');
  let v;
  if (id) {
    try { v = await yts({ videoId: id }); } catch {}
    v = v || {}; v.url = `https://www.youtube.com/watch?v=${id}`;
  } else {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('search timed out')), 12000));
    let res;
    try { res = await Promise.race([yts(String(query)), timeout]); }
    catch (e) { logError('Play', `search: ${e.message}`); res = null; }
    const vids = Array.isArray(res?.videos) ? res.videos : [];
    v = vids.find((x) => x.seconds > 0 && x.seconds <= 20 * 60) || vids[0];
    // No YouTube result: still play something via the preview backup.
    if (!v) return { url: '', title: String(query), artist: '', duration: '', views: '', thumb: '' };
  }
  return {
    url: v.url,
    title: v.title || 'Unknown title',
    artist: v.author?.name || v.author || 'Unknown artist',
    duration: v.timestamp || v.duration?.timestamp || '',
    views: fmtViews(v.views),
    thumb: v.thumbnail || v.image || '',
  };
}

// Card -> music -> follow-up reply.
async function sendFullSong(sock, jid, query, { asDocument = false, title = 'play', ftFn = (x) => x } = {}) {
  const track = await resolveTrack(query);
  const card = formatWhatsAppReply(ftFn([
    `Title: ${track.title}`,
    track.artist ? `Artist: ${track.artist}` : '',
    track.duration ? `Duration: ${track.duration}` : '',
    track.views ? `Views: ${track.views}` : '',
    'Source: YouTube',
    'Quality: MP3 · Full song',
  ].filter(Boolean).join('\n')), { title, platform: 'WhatsApp' });

  // Send the info card while full-track sources download.
  const cardSent = (async () => {
    if (track.thumb) { try { await sock.sendMessage(jid, { image: { url: track.thumb }, caption: card }); return; } catch {} }
    try { await sock.sendMessage(jid, { text: card }); } catch {}
  })();
  const dl = downloadFullAudio(track.url);
  dl.catch(() => {});
  await cardSent;
  const { buf, mime, title: dlTitle } = await dl;

  const ext = mime === 'audio/mp4' ? 'm4a' : mime === 'audio/ogg' ? 'ogg' : mime === 'audio/wav' ? 'wav' : mime === 'audio/webm' ? 'webm' : 'mp3';
  const fileName = `${safeName(track.title || dlTitle)}.${ext}`;
  if (asDocument) await sock.sendMessage(jid, { document: buf, mimetype: mime, fileName });
  else await sock.sendMessage(jid, { audio: buf, mimetype: mime, fileName, ptt: false });

  try {
    await sock.sendMessage(jid, { text: formatWhatsAppReply(ftFn([
      `✅ Now playing: ${track.title}`,
      track.artist ? `Artist: ${track.artist}` : '',
      'Enjoy the full song',
      'Next: .play <song> · .lyrics <song> · .video <song>',
    ].filter(Boolean).join('\n')), { title, platform: 'WhatsApp' }) });
  } catch { /* the music already played */ }
  return track;
}

module.exports = { sendFullSong, downloadFullAudio, downloadWithPreviewFallback, resolveTrack, bestAudioLink, sniffAudio };
