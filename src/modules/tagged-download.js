
import { execFile } from 'node:child_process';
import { lookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch } from 'undici';
import { promisify } from 'node:util';
import {
  mkdtemp,
  rm,
  stat,
  open,
  truncate,
  appendFile
} from 'node:fs/promises';
import {
  createWriteStream,
  createReadStream
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseSongFileType } from './song_filetype.js';
import { qrcDecrypt } from '../algorithms/qrc.js';

const run = promisify(execFile);

const FORMATS = {
  F000: 'flac',
  AI00: 'flac',
  Q000: 'flac',
  M800: 'mp3',
  M500: 'mp3'
};

const MAX_AUDIO = 200 * 1024 * 1024;
const MAX_COVER = 5 * 1024 * 1024;

let active = 0;

// ==================== 基础工具 ====================

function fail(status, message) {
  throw Object.assign(new Error(message), {
    statusCode: status
  });
}

function names(value) {
  if (Array.isArray(value)) {
    return value
      .map(v => typeof v === 'string' ? v : v?.name)
      .filter(Boolean)
      .join(' / ');
  }

  return typeof value === 'string' ? value : '';
}

function tag(value) {
  return String(value ?? '')
    .replace(/\0/g, '')
    .trim();
}

function cleanName(value) {
  return tag(value)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 160) || 'audio';
}

// ==================== 公网地址检查 ====================
// 无 CDN 域名白名单
// 保留本机和局域网地址防护

const blocked = new BlockList();

for (const [ip, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
]) {
  blocked.addSubnet(ip, prefix, 'ipv4');
}

const globalV6 = new BlockList();

globalV6.addSubnet('2000::', 3, 'ipv6');

for (const [ip, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20]
]) {
  blocked.addSubnet(ip, prefix, 'ipv6');
}

function publicAddress(address) {
  const family = isIP(address);

  if (family === 4) {
    return !blocked.check(address, 'ipv4');
  }

  if (family === 6) {
    return (
      globalV6.check(address, 'ipv6') &&
      !blocked.check(address, 'ipv6')
    );
  }

  return false;
}

function publicLookup(hostname, options, callback) {
  const opts =
    typeof options === 'number'
      ? { family: options }
      : (options ?? {});

  lookup(
    hostname,
    { ...opts, all: true },
    (err, addresses) => {
      if (err) return callback(err);

      if (
        !addresses.length ||
        addresses.some(a => !publicAddress(a.address))
      ) {
        return callback(
          Object.assign(
            new Error('资源地址解析到非公网 IP'),
            { code: 'EACCES' }
          )
        );
      }

      if (opts.all) {
        return callback(null, addresses);
      }

      callback(
        null,
        addresses[0].address,
        addresses[0].family
      );
    }
  );
}

const downloadAgent = new Agent({
  connect: {
    lookup: publicLookup
  }
});

function allowedUrl(raw) {
  let u;

  try {
    u = new URL(raw);
  } catch {
    fail(502, '上游返回的资源地址无效');
  }

  const host = u.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

  const normalized = host.replace(/\.$/, '');

  if (
    !['http:', 'https:'].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.port
  ) {
    fail(
      502,
      '资源地址必须为标准 HTTP/HTTPS URL，且不能包含凭证或自定义端口'
    );
  }

  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    (isIP(host) && !publicAddress(host))
  ) {
    fail(502, '资源地址指向非公网服务');
  }

  return u;
}

// ==================== 下载文件 ====================

async function fetchFile(raw, path, max) {
  let url = allowedUrl(raw);

  const signal = AbortSignal.timeout(120000);

  for (let i = 0; i < 5; i++) {
    const res = await fetch(url, {
      redirect: 'manual',
      signal,
      dispatcher: downloadAgent
    });

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location');

      await res.body?.cancel();

      if (!location) {
        fail(502, '资源重定向无地址');
      }

      url = allowedUrl(
        new URL(location, url).href
      );

      continue;
    }

    if (
      res.status !== 200 ||
      !res.body ||
      Number(res.headers.get('content-length')) > max
    ) {
      await res.body?.cancel();

      fail(
        502,
        '上游资源不可用或文件超过大小限制'
      );
    }

    let length = 0;

    const limiter = new Transform({
      transform(chunk, enc, cb) {
        length += chunk.length;

        cb(
          length > max
            ? new Error('文件超过大小限制')
            : null,
          chunk
        );
      }
    });

    await pipeline(
      Readable.fromWeb(res.body),
      limiter,
      createWriteStream(path, {
        flags: 'wx'
      })
    );

    if (!length) {
      fail(502, '上游资源为空');
    }

    return;
  }

  fail(502, '资源重定向过多');
}

// ==================== 读取文件头 ====================

async function header(path, n) {
  const file = await open(path, 'r');

  try {
    const b = Buffer.alloc(n);

    const { bytesRead } = await file.read(
      b,
      0,
      n,
      0
    );

    return b.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

// ==================== 获取专辑封面 ====================

async function getCover(albumMid, dir) {
  if (!/^[A-Za-z0-9]{1,40}$/.test(albumMid ?? '')) {
    return null;
  }

  const cover = join(dir, 'cover.jpg');

  // 优先高清封面
  for (const size of [800, 500, 300]) {
    try {
      await fetchFile(
        `https://y.gtimg.cn/music/photo_new/T002R${size}x${size}M000${albumMid}.jpg`,
        cover,
        MAX_COVER
      );

      const b = await header(cover, 3);

      if (
        b[0] === 0xff &&
        b[1] === 0xd8 &&
        b[2] === 0xff
      ) {
        return cover;
      }

    } catch {
      // 尝试下一种封面分辨率
    }

    await rm(cover, { force: true });
  }

  // 封面失败不影响音频下载
  return null;
}

// ==================== FFmpeg 参数 ====================

export function ffmpegArgs(
  input,
  cover,
  output,
  format,
  metadata
) {
  const args = [
    '-hide_banner',
    '-loglevel', 'error',
    '-nostdin',
    '-n',

    '-f', format,
    '-i', input
  ];

  if (cover) {
    args.push(
      '-f', 'mjpeg',
      '-i', cover
    );
  }

  args.push(
    '-map', '0:a:0',
    '-map_metadata', '0',

    // 直接复制原始音频流
    // 不重新编码
    '-c:a', 'copy'
  );

  if (cover) {
    args.push(
      '-map', '1:v:0',
      '-c:v', 'copy',

      '-disposition:v:0', 'attached_pic',

      '-metadata:s:v:0', 'title=Album cover',
      '-metadata:s:v:0', 'comment=Cover (front)'
    );
  }

  if (format === 'mp3') {
    args.push(
      '-id3v2_version', '3'
    );
  }

  for (const [key, value] of Object.entries(metadata)) {
    const text = tag(value);

    if (text) {
      args.push(
        '-metadata',
        `${key}=${text.slice(
          0,
          key === 'lyrics' ? 8000 : 1000
        )}`
      );
    }
  }

  args.push(
    '-f', format,
    output
  );

  return args;
}

// ====================================================
// FLAC 完整性校验及尾部修复
//
// 仅删除最后一个有效 FLAC 音频帧之后的无效数据
// 不重新编码
// 不修改正常音频帧
// 修复失败自动恢复
// ====================================================

export async function repairFlacTail(file) {
  const flac =
    process.env.FLAC_PATH || 'flac';

  const ffprobe =
    process.env.FFPROBE_PATH || 'ffprobe';

  const opts = {
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024
  };

  const test = () =>
    run(
      flac,
      ['-t', '--silent', file],
      opts
    );

  // 正常文件直接通过
  try {
    await test();

    return 0;

  } catch (e) {
    if (
      e.code === 'ENOENT' ||
      e.killed ||
      !String(e.stderr).includes('LOST_SYNC')
    ) {
      throw e;
    }
  }

  // ==========================================
  // 检查 FLAC STREAMINFO
  // 必须包含原始采样数及 PCM MD5
  // ==========================================

  const h = await header(file, 42);

  if (
    h.length !== 42 ||
    h.toString('ascii', 0, 4) !== 'fLaC' ||
    (h[4] & 0x7f) !== 0 ||
    h.readUIntBE(5, 3) !== 34 ||
    (h.readBigUInt64BE(18) & 0xfffffffffn) === 0n ||
    h.subarray(26, 42).every(x => x === 0)
  ) {
    throw new Error(
      'FLAC 缺少可验证的原始采样数或 PCM MD5，拒绝截断'
    );
  }

  // ==========================================
  // 获取最后一个 FLAC 音频帧的位置
  // ==========================================

  const { stdout } = await run(
    ffprobe,
    [
      '-v', 'error',
      '-select_streams', 'a:0',
      '-show_packets',
      '-show_entries', 'packet=pos',
      '-of', 'csv=p=0',
      file
    ],
    opts
  );

  const last = stdout
    .trim()
    .split(/\r?\n/)
    .at(-1);

  const pos = Number(last);

  const { size } = await stat(file);

  if (
    !/^\d+$/.test(last ?? '') ||
    !Number.isSafeInteger(pos) ||
    pos < 42 ||
    pos >= size ||
    size - pos > 2 * 1024 * 1024
  ) {
    throw new Error(
      '无法定位最后的 FLAC 音频帧'
    );
  }

  // ==========================================
  // 读取最后一个音频帧及尾部异常数据
  // ==========================================

  const handle = await open(file, 'r');

  const tail = Buffer.alloc(size - pos);

  try {
    let offset = 0;

    while (offset < tail.length) {
      const { bytesRead } = await handle.read(
        tail,
        offset,
        tail.length - offset,
        pos + offset
      );

      if (!bytesRead) {
        throw new Error(
          '无法完整读取 FLAC 尾帧'
        );
      }

      offset += bytesRead;
    }

  } finally {
    await handle.close();
  }

  if (
    tail[0] !== 0xff ||
    (tail[1] & 0xfe) !== 0xf8
  ) {
    throw new Error(
      '末尾数据包不是 FLAC 帧'
    );
  }

  // ==========================================
  // CRC-16 校验
  // 定位最后一个完整 FLAC 音频帧
  // ==========================================

  let crc = 0;

  const ends = [];

  for (let i = 0; i < tail.length; i++) {
    crc ^= tail[i] << 8;

    for (let j = 0; j < 8; j++) {
      crc = (
        (crc << 1) ^
        ((crc & 0x8000) ? 0x8005 : 0)
      ) & 0xffff;
    }

    const extra = tail.length - i - 1;

    if (
      crc === 0 &&
      i >= 5 &&
      extra > 0 &&
      extra <= 4096
    ) {
      ends.push(i + 1);
    }
  }

  // ==========================================
  // 尝试修复
  // 每次截断后执行完整 FLAC 校验
  // 失败则恢复原始数据
  // ==========================================

  for (const end of ends.reverse().slice(0, 8)) {
    await truncate(
      file,
      pos + end
    );

    try {
      await test();

    } catch (e) {
      // 恢复之前删除的所有尾部数据
      await appendFile(
        file,
        tail.subarray(end)
      );

      if (
        e.code === 'ENOENT' ||
        e.killed
      ) {
        throw e;
      }

      continue;
    }

    const removed = tail.length - end;

    console.log(
      `[FLAC] 已清除 ${removed} 个无效尾部字节`
    );

    return removed;
  }

  throw new Error(
    '未找到通过完整性校验的 FLAC 尾部修复位置'
  );
}

// ====================================================
// 下载主函数
// ====================================================

export async function taggedDownload(ctx, client) {
  const mid = String(
    ctx.query.mid ?? ''
  );

  const quality = String(
    ctx.query.type ?? 'F000'
  ).toUpperCase();

  if (!/^[A-Za-z0-9]{1,20}$/.test(mid)) {
    fail(400, '歌曲 MID 无效');
  }

  if (!Object.hasOwn(FORMATS, quality)) {
    fail(
      400,
      '该音质暂不支持自动写入标签'
    );
  }

  if (active >= 2) {
    fail(
      429,
      '正在处理其他下载，请稍后重试'
    );
  }

  active++;

  let dir;
  let streaming = false;
  let cleaned = false;

  // 清理临时文件
  const cleanup = async () => {
    if (cleaned) return;

    cleaned = true;

    active--;

    if (dir) {
      await rm(dir, {
        recursive: true,
        force: true
      }).catch(() => {});
    }
  };

  try {
    const ffmpeg =
      process.env.FFMPEG_PATH || 'ffmpeg';

    const format = FORMATS[quality];

    // ======================================
    // 获取歌曲详情
    // ======================================

    const detail = await client.song.getDetail(
      [mid]
    );

    const track = detail?.tracks?.[0];

    if (!track) {
      fail(502, '无法获取歌曲信息');
    }

    const title = track.name || mid;

    const artist = names(track.singer);

    // ======================================
    // 获取当前账号有权访问的音频地址
    // ======================================

    const urls = await client.song.getPlayUrls(
      [mid],
      parseSongFileType(quality) ?? quality
    );

    const info = urls?.[mid];

    if (!info?.url) {
      fail(
        403,
        info?.error || '当前账户没有可用资源'
      );
    }

    // ======================================
    // 创建临时目录
    // ======================================

    dir = await mkdtemp(
      join(tmpdir(), 'qqmusic-tag-')
    );

    const input = join(
      dir,
      `input.${format}`
    );

    const output = join(
      dir,
      `output.${format}`
    );

    // ======================================
    // 并行下载原始音频和高清封面
    // ======================================

    const [audioResult, coverResult] =
      await Promise.allSettled([
        fetchFile(
          info.url,
          input,
          MAX_AUDIO
        ),

        getCover(
          track.album?.mid,
          dir
        )
      ]);

    if (audioResult.status === 'rejected') {
      throw audioResult.reason;
    }

    const cover =
      coverResult.status === 'fulfilled'
        ? coverResult.value
        : null;

    // ======================================
    // 获取歌词
    // ======================================

    let lyrics = '';

    try {
      const data = await client.song.getLyrics(
        mid,
        {
          trans: false,
          roma: false,
          qrc: false
        }
      );

      if (data?.lyric) {
        lyrics = data.crypt === 1
          ? qrcDecrypt(data.lyric)
          : data.lyric;
      }

      if (typeof lyrics !== 'string') {
        lyrics = '';
      }

    } catch {
      // 歌词获取失败不影响下载
    }

    // ======================================
    // 构建歌曲元数据
    // ======================================

    const metadata = {
      title,

      artist,

      album: track.album?.name,

      album_artist:
        names(
          track.album?.singer ||
          track.album?.artist
        ) || artist,

      date:
        track.time_public ||
        track.album?.time_public,

      track:
        Number(track.index_album) > 0
          ? track.index_album
          : '',

      disc:
        Number(track.index_cd) > 0
          ? track.index_cd
          : '',

      QQMUSIC_MID:
        track.mid || mid,

      QQMUSIC_ID:
        track.id,

      lyrics
    };

    // ======================================
    // 写入歌曲信息及专辑封面
    // 保留原始音频编码
    // ======================================

    try {
      await run(
        ffmpeg,

        ffmpegArgs(
          input,
          cover,
          output,
          format,
          metadata
        ),

        {
          timeout: 120000,
          windowsHide: true,
          maxBuffer: 1024 * 1024
        }
      );

    } catch (e) {
      if (e.code === 'ENOENT') {
        fail(
          503,
          '未找到 FFmpeg，请检查 PATH'
        );
      }

      console.error(
        '[FFmpeg]',
        e.stderr || e.message
      );

      fail(
        502,
        '音频标签写入失败'
      );
    }

    // ======================================
    // FLAC 完整性校验与自动修复
    // ======================================

    if (format === 'flac') {
      try {
        await repairFlacTail(output);

      } catch (e) {
        if (e.code === 'ENOENT') {
          fail(
            503,
            '未找到 flac 或 ffprobe，请安装并加入 PATH'
          );
        }

        console.error(
          '[FLAC]',
          e.stderr || e.message
        );

        fail(
          502,
          'FLAC 完整性校验或尾部修复失败，未返回损坏文件'
        );
      }
    }

    // ======================================
    // 文件命名：歌名 - 歌手名
    // ======================================

    const filename = cleanName(
      artist
        ? `${title} - ${artist}`
        : title
    ) + `.${format}`;

    const { size } = await stat(output);

    ctx.type =
      format === 'flac'
        ? 'audio/flac'
        : 'audio/mpeg';

    ctx.attachment(filename);

    ctx.set(
      'Cache-Control',
      'no-store'
    );

    ctx.length = size;

    // ======================================
    // 返回文件
    // ======================================

    const stream = createReadStream(output);

    stream.once('close', () => {
      void cleanup();
    });

    ctx.res.once('close', () => {
      stream.destroy();
    });

    ctx.body = stream;

    streaming = true;

  } finally {
    if (!streaming) {
      await cleanup();
    }
  }
}
