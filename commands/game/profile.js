const { SlashCommandBuilder, EmbedBuilder, AttachmentBuilder, ApplicationIntegrationType, InteractionContextType } = require('discord.js');
const { createCanvas } = require('canvas');
const path = require('path');
const fs = require('fs');
const User = require('../../models/User');
const { getCardDetail } = require('../../utils/attendance');
const { EMBED_COLOR } = require('../../utils/constants');
const { t } = require('../../utils/i18n');
const { ensureFontsRegistered, getFontFamily } = require('../../utils/fonts');
const { loadCachedImage } = require('../../utils/httpCache');
const { ELEMENT_ICONS, ELEMENT_COLORS, RARITY_COLORS, getProfessionIcons } = require('../../utils/operatorEnums');
const {
    _buildDisplayMedals: buildDisplayMedals,
    _getMedalIconUrl: getMedalIconUrl,
    _getEffectiveLevel: getEffectiveLevel,
    _drawHexagon: drawHexagon,
    _drawRoundedRect: drawRoundedRect,
    _CERTIFY_BADGE_URL: CERTIFY_BADGE_URL,
} = require('./achieve');

ensureFontsRegistered();

const CANVAS_W = 1280;
const CANVAS_H = 756;
const RENDER_SCALE = 2;
const SPLIT_Y = 456;
const HEADER_H = 44;

const SERVER_ID_TO_NAME = {
    '1': 'China Mainland',
    '57': 'China-tmp',
    '2': 'Asia',
    '3': 'Americas/Europe',
};

const PALETTE = {
    yellow: '#F4D216',
    yellowDark: '#C9A800',
    green: '#2ECC71',
    greenDeep: '#1D6B3F',
    darkTop: '#2B2E33',
    darkMid: '#1E2024',
    darkBot: '#15171A',
    darkCard: 'rgba(18, 20, 24, 0.86)',
    darkBorder: 'rgba(255, 255, 255, 0.13)',
    lightTop: '#ECEEEF',
    lightBot: '#DFE2E6',
    lightCard: '#F6F7F9',
    lightBorder: '#CFD3DA',
    textWhite: '#FFFFFF',
    textLightSub: '#A9AFBA',
    textDark: '#16181D',
    textDarkSub: '#5A5F6A',
    progressBg: '#D8DCE2',
    passAccent: '#22252A',
    bracketMuted: '#AEB4BF',
};

function getText(lang, key, fallback) {
    const translated = t(lang, key);
    return translated === key ? fallback : translated;
}

function setFont(ctx, lang, size, weight = 'normal') {
    const family = getFontFamily(lang);
    ctx.font = `${weight} ${size}px "${family}", Arial, sans-serif`;
}

function drawText(ctx, lang, text, x, y, size, color, align = 'left', weight = 'normal', baseline = 'middle') {
    ctx.fillStyle = color;
    setFont(ctx, lang, size, weight);
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    ctx.fillText(String(text ?? ''), x, y);
}

function drawTruncatedText(ctx, lang, text, x, y, maxWidth, size, color, align = 'left', weight = 'normal') {
    const raw = String(text ?? '');
    ctx.fillStyle = color;
    setFont(ctx, lang, size, weight);
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';

    if (maxWidth <= 0 || ctx.measureText(raw).width <= maxWidth) {
        ctx.fillText(raw, x, y);
        return;
    }

    const ellipsis = '…';
    let out = raw;
    while (out.length > 0 && ctx.measureText(out + ellipsis).width > maxWidth) {
        out = out.slice(0, -1);
    }
    ctx.fillText(out + ellipsis, x, y);
}

function drawPolygon(ctx, points, fill, stroke = null, lineWidth = 1) {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.closePath();
    if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
    }
    if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
    }
}

function drawTechBar(ctx, x, y, w, h, progress, max, color, bgColor = PALETTE.progressBg) {
    const slant = Math.min(8, h * 0.8);
    drawPolygon(ctx, [
        { x: x + slant, y },
        { x: x + w, y },
        { x: x + w - slant, y: y + h },
        { x, y: y + h },
    ], bgColor);

    const safeMax = max > 0 ? max : 1;
    const ratio = Math.max(0, Math.min(1, progress / safeMax));
    const fillW = ratio * w;
    if (fillW > slant * 0.5) {
        drawPolygon(ctx, [
            { x: x + slant, y },
            { x: x + fillW, y },
            { x: x + Math.max(slant, fillW) - slant, y: y + h },
            { x, y: y + h },
        ], color);
    }
}

function drawDecoratedTitle(ctx, lang, text, x, y, textSize, bracketSize, textColor, bracketColor) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    setFont(ctx, lang, bracketSize, '900');
    ctx.fillStyle = bracketColor;
    ctx.fillText('[  ', x, y - 1);
    const leftW = ctx.measureText('[  ').width;

    setFont(ctx, lang, textSize, 'bold');
    ctx.fillStyle = textColor;
    ctx.fillText(text, x + leftW, y);
    const textW = ctx.measureText(text).width;

    setFont(ctx, lang, bracketSize, '900');
    ctx.fillStyle = bracketColor;
    ctx.fillText('  ]', x + leftW + textW - 2, y - 1);
}

function drawImageCover(ctx, img, x, y, w, h, alignTop = false) {
    const imgRatio = img.width / img.height;
    const boxRatio = w / h;
    let sx = 0;
    let sy = 0;
    let sw = img.width;
    let sh = img.height;
    if (imgRatio > boxRatio) {
        sw = img.height * boxRatio;
        sx = (img.width - sw) / 2;
    } else {
        sh = img.width / boxRatio;
        sy = alignTop ? 0 : (img.height - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

// 載入單張本地圖片並強制反白染色，供小尺寸職業與屬性徽章疊加使用
const whiteIconCache = new Map();
async function loadWhiteIcon(src) {
    if (!src) return null;
    if (whiteIconCache.has(src)) return whiteIconCache.get(src);
    const promise = (async () => {
        const img = await loadCachedImage(src).catch(() => null);
        if (!img) return null;
        const w = img.width || 64;
        const h = img.height || 64;
        const off = createCanvas(w, h);
        const offCtx = off.getContext('2d');
        offCtx.drawImage(img, 0, 0, w, h);
        offCtx.globalCompositeOperation = 'source-in';
        offCtx.fillStyle = '#FFFFFF';
        offCtx.fillRect(0, 0, w, h);
        return off;
    })();
    whiteIconCache.set(src, promise);
    return promise;
}

function formatAwakenDate(createTime, fallback) {
    if (!createTime) return fallback;
    const ts = Number.parseInt(createTime, 10);
    if (!Number.isFinite(ts) || ts <= 0) return fallback;
    const date = new Date(ts * 1000);
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}/${m}/${d}`;
}

function resolveShowcaseChars(detail) {
    const allChars = Array.isArray(detail?.chars) ? detail.chars : [];
    const charMap = new Map(allChars.map((c) => [c.id, c]));
    const configuredIds = Array.isArray(detail?.config?.charIds) ? detail.config.charIds : [];

    const selected = [];
    for (const id of configuredIds) {
        const found = charMap.get(id);
        if (found) selected.push(found);
        if (selected.length >= 4) break;
    }

    if (selected.length === 0 && allChars.length > 0) {
        const sorted = [...allChars].sort((a, b) => {
            if ((b.level || 0) !== (a.level || 0)) return (b.level || 0) - (a.level || 0);
            const ra = Number.parseInt(a.charData?.rarity?.value || '0', 10);
            const rb = Number.parseInt(b.charData?.rarity?.value || '0', 10);
            return rb - ra;
        });
        return sorted.slice(0, 4);
    }

    return selected;
}

function drawBackgroundAndHeader(ctx, lang, serverName) {
    // 1. 上半部深色基地建築背景
    const darkGrad = ctx.createLinearGradient(0, HEADER_H, 0, SPLIT_Y);
    darkGrad.addColorStop(0, PALETTE.darkTop);
    darkGrad.addColorStop(0.55, PALETTE.darkMid);
    darkGrad.addColorStop(1, PALETTE.darkBot);
    ctx.fillStyle = darkGrad;
    ctx.fillRect(0, HEADER_H, CANVAS_W, SPLIT_Y - HEADER_H);

    // 幾何透視弧線與工業格線（模擬參考圖深色建築弧面結構）
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, HEADER_H, CANVAS_W, SPLIT_Y - HEADER_H);
    ctx.clip();

    const glow = ctx.createRadialGradient(340, 180, 40, 480, 260, 680);
    glow.addColorStop(0, 'rgba(255, 255, 255, 0.06)');
    glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, HEADER_H, CANVAS_W, SPLIT_Y - HEADER_H);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.028)';
    ctx.lineWidth = 1;
    for (let y = HEADER_H; y < SPLIT_Y; y += 44) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(CANVAS_W, y);
        ctx.stroke();
    }
    for (let x = 0; x < CANVAS_W; x += 44) {
        ctx.beginPath();
        ctx.moveTo(x, HEADER_H);
        ctx.lineTo(x, SPLIT_Y);
        ctx.stroke();
    }

    for (let r = 220; r <= 780; r += 36) {
        ctx.beginPath();
        ctx.arc(620, 660, r, Math.PI * 1.05, Math.PI * 1.95);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.032)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
    }
    ctx.restore();

    // 2. 下半部淺色工業面板背景
    const lightGrad = ctx.createLinearGradient(0, SPLIT_Y, 0, CANVAS_H);
    lightGrad.addColorStop(0, PALETTE.lightTop);
    lightGrad.addColorStop(1, PALETTE.lightBot);
    ctx.fillStyle = lightGrad;
    ctx.fillRect(0, SPLIT_Y, CANVAS_W, CANVAS_H - SPLIT_Y);

    ctx.strokeStyle = 'rgba(0, 0, 0, 0.028)';
    ctx.lineWidth = 1;
    for (let y = SPLIT_Y + 40; y < CANVAS_H; y += 40) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(CANVAS_W, y);
        ctx.stroke();
    }
    for (let x = 40; x < CANVAS_W; x += 40) {
        ctx.beginPath();
        ctx.moveTo(x, SPLIT_Y);
        ctx.lineTo(x, CANVAS_H);
        ctx.stroke();
    }

    // 上下分界線與微投影
    ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
    ctx.fillRect(0, SPLIT_Y, CANVAS_W, 3);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.fillRect(0, SPLIT_Y - 1, CANVAS_W, 1);

    // 3. 頂部銀灰斜紋導覽帶
    const headGrad = ctx.createLinearGradient(0, 0, CANVAS_W, 0);
    headGrad.addColorStop(0, '#E3E5E8');
    headGrad.addColorStop(0.5, '#D2D5DA');
    headGrad.addColorStop(1, '#DFE1E5');
    ctx.fillStyle = headGrad;
    ctx.fillRect(0, 0, CANVAS_W, HEADER_H);

    ctx.save();
    ctx.beginPath();
    ctx.rect(340, 0, 600, HEADER_H);
    ctx.clip();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.055)';
    ctx.lineWidth = 4;
    for (let x = 320; x < 980; x += 12) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x - 24, HEADER_H);
        ctx.stroke();
    }
    ctx.restore();

    ctx.fillStyle = '#A8ACB4';
    ctx.fillRect(0, HEADER_H - 1, CANVAS_W, 1.5);

    const cardLabel = getText(lang, 'img_profile_card', '個人名片');
    drawText(ctx, lang, `//  ${cardLabel}`, 44, HEADER_H / 2, 15, '#25272C', 'left', '900');
    const labelW = ctx.measureText(`//  ${cardLabel}`).width;
    drawText(ctx, lang, '/ ENDFIELD PROFILE', 56 + labelW, HEADER_H / 2 + 1, 11, '#6C727D', 'left', 'bold');

    if (serverName) {
        setFont(ctx, lang, 12, 'bold');
        const pillW = ctx.measureText(serverName).width + 30;
        const pillX = CANVAS_W - 44 - pillW;
        const pillY = 11;
        drawRoundedRect(ctx, pillX, pillY, pillW, 22, 4);
        ctx.fillStyle = '#25282E';
        ctx.fill();
        ctx.fillStyle = PALETTE.yellow;
        ctx.fillRect(pillX + 8, pillY + 8, 6, 6);
        drawText(ctx, lang, serverName, pillX + 20, pillY + 11, 12, '#EAECEF', 'left', 'bold');
    }
}

// 四芒星軌跡準星（用於玩家名稱旁與戰爭迴響評價欄）
function drawEndfieldReticleSymbol(ctx, cx, cy, size, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;

    // 外圍雙弧校準括弧
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.56, -Math.PI * 0.34, Math.PI * 0.34);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.56, Math.PI * 0.66, Math.PI * 1.34);
    ctx.stroke();

    // 內圈微環
    ctx.globalAlpha *= 0.65;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.28, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;

    // 尖銳四芒星針狀軸線（上長下長、左右微收束）
    const vLen = size * 0.92;
    const hLen = size * 0.78;
    const waist = size * 0.14;
    drawPolygon(ctx, [
        { x: cx, y: cy - vLen },
        { x: cx + waist, y: cy - waist },
        { x: cx + hLen, y: cy },
        { x: cx + waist, y: cy + waist },
        { x: cx, y: cy + vLen },
        { x: cx - waist, y: cy + waist },
        { x: cx - hLen, y: cy },
        { x: cx - waist, y: cy - waist },
    ], color);
    ctx.restore();
}

// 權限等階雙層倒角盾徽
function drawAuthorityBadgeIcon(ctx, cx, cy, r, color) {
    ctx.save();
    const outer = [];
    const inner = [];
    for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 3) * i - Math.PI / 2;
        outer.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
        inner.push({ x: cx + Math.cos(ang) * (r * 0.56), y: cy + Math.sin(ang) * (r * 0.56) });
    }
    drawPolygon(ctx, outer, 'rgba(255, 255, 255, 0.06)', color, 1.5);
    drawPolygon(ctx, inner, null, color, 1.2);

    // 三向 Y 形放射刻度與核心亮點
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    [0, 2, 4].forEach((idx) => {
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(outer[idx].x * 0.92 + cx * 0.08, outer[idx].y * 0.92 + cy * 0.08);
        ctx.stroke();
    });
    drawPolygon(ctx, [
        { x: cx, y: cy - 3 },
        { x: cx + 3, y: cy },
        { x: cx, y: cy + 3 },
        { x: cx - 3, y: cy },
    ], PALETTE.yellow);
    ctx.restore();
}

// 探索等級軌道雷達徽章
function drawExploreBadgeIcon(ctx, cx, cy, r, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.5;

    // 雙側軌道括弧與側翼線
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.92, -Math.PI * 0.36, Math.PI * 0.36);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.92, Math.PI * 0.64, Math.PI * 1.36);
    ctx.stroke();

    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.54, 0, Math.PI * 2);
    ctx.stroke();

    // 十字校準微刻與菱形核心
    ctx.beginPath();
    ctx.moveTo(cx - r * 1.15, cy);
    ctx.lineTo(cx - r * 0.62, cy);
    ctx.moveTo(cx + r * 0.62, cy);
    ctx.lineTo(cx + r * 1.15, cy);
    ctx.moveTo(cx, cy - r * 0.95);
    ctx.lineTo(cx, cy - r * 0.56);
    ctx.moveTo(cx, cy + r * 0.56);
    ctx.lineTo(cx, cy + r * 0.95);
    ctx.stroke();

    drawPolygon(ctx, [
        { x: cx, y: cy - 3.2 },
        { x: cx + 3.2, y: cy },
        { x: cx, y: cy + 3.2 },
        { x: cx - 3.2, y: cy },
    ], color);
    ctx.restore();
}

// 主線章節多翼結晶徽章
function drawStoryCrestEmblem(ctx, cx, cy) {
    ctx.save();
    // 外環虛線軌道與四角卡榫
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(cx, cy, 22, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // 左右對稱飛翼結晶
    drawPolygon(ctx, [
        { x: cx - 6, y: cy - 5 },
        { x: cx - 22, y: cy - 11 },
        { x: cx - 15, y: cy + 1 },
        { x: cx - 20, y: cy + 11 },
        { x: cx - 6, y: cy + 6 },
    ], 'rgba(255, 255, 255, 0.22)', 'rgba(255, 255, 255, 0.72)', 1.1);

    drawPolygon(ctx, [
        { x: cx + 6, y: cy - 5 },
        { x: cx + 22, y: cy - 11 },
        { x: cx + 15, y: cy + 1 },
        { x: cx + 20, y: cy + 11 },
        { x: cx + 6, y: cy + 6 },
    ], 'rgba(255, 255, 255, 0.22)', 'rgba(255, 255, 255, 0.72)', 1.1);

    // 中央縱向稜槍與結晶核心
    drawPolygon(ctx, [
        { x: cx, y: cy - 24 },
        { x: cx + 7, y: cy - 6 },
        { x: cx + 5, y: cy + 9 },
        { x: cx, y: cy + 24 },
        { x: cx - 5, y: cy + 9 },
        { x: cx - 7, y: cy - 6 },
    ], 'rgba(234, 236, 239, 0.2)', '#EAECEF', 1.3);

    drawPolygon(ctx, [
        { x: cx, y: cy - 9 },
        { x: cx + 4.5, y: cy },
        { x: cx, y: cy + 9 },
        { x: cx - 4.5, y: cy },
    ], '#FFFFFF');
    ctx.restore();
}

// 光榮之路等距方塊浮水印與 [X] 工業符號
function drawPathOfGloryLeftDecor(ctx, cardX, cardY) {
    ctx.save();
    // 等距 3D 立方體 + 外六角框浮水印（參考圖右下角立方體結構）
    const hx = cardX + 128;
    const hy = cardY + 86;
    const hr = 42;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.065)';
    ctx.lineWidth = 1.6;
    drawHexagon(ctx, hx, hy, hr * 1.9, hr * 2.1);
    ctx.stroke();

    const cubeR = 24;
    const topPts = [];
    for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 2;
        topPts.push({ x: hx + Math.cos(a) * cubeR, y: hy + Math.sin(a) * cubeR });
    }
    drawPolygon(ctx, [topPts[5], topPts[0], topPts[1], { x: hx, y: hy }], 'rgba(0, 0, 0, 0.045)', 'rgba(0, 0, 0, 0.08)', 1.2);
    drawPolygon(ctx, [{ x: hx, y: hy }, topPts[1], topPts[2], topPts[3]], 'rgba(0, 0, 0, 0.075)', 'rgba(0, 0, 0, 0.08)', 1.2);
    drawPolygon(ctx, [topPts[5], { x: hx, y: hy }, topPts[3], topPts[4]], 'rgba(0, 0, 0, 0.03)', 'rgba(0, 0, 0, 0.08)', 1.2);

    // 左上角精密 [><] 括弧符號
    const bx = cardX + 18;
    const by = cardY + 17;
    ctx.strokeStyle = '#383D47';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(bx + 4, by);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx, by + 16);
    ctx.lineTo(bx + 4, by + 16);
    ctx.moveTo(bx + 22, by);
    ctx.lineTo(bx + 26, by);
    ctx.lineTo(bx + 26, by + 16);
    ctx.lineTo(bx + 22, by + 16);
    ctx.stroke();

    drawPolygon(ctx, [
        { x: bx + 6, y: by + 3 },
        { x: bx + 9, y: by + 3 },
        { x: bx + 13, y: by + 8 },
        { x: bx + 9, y: by + 13 },
        { x: bx + 6, y: by + 13 },
        { x: bx + 10, y: by + 8 },
    ], '#383D47');
    drawPolygon(ctx, [
        { x: bx + 20, y: by + 3 },
        { x: bx + 17, y: by + 3 },
        { x: bx + 13, y: by + 8 },
        { x: bx + 17, y: by + 13 },
        { x: bx + 20, y: by + 13 },
        { x: bx + 16, y: by + 8 },
    ], '#383D47');

    // E-7 微型編號線與點狀遙測標記
    ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
    ctx.fillRect(bx + 32, by + 7, 16, 1.5);
    ctx.fillRect(bx + 32, by + 11, 9, 1.5);
    ctx.restore();
}

// 幹員展示左側雙人戰術剪影
function drawDualOperatorSilhouette(ctx, x, y) {
    ctx.save();
    const drawBust = (bx, by, scale, alphaFill, alphaStroke) => {
        ctx.save();
        ctx.translate(bx, by);
        ctx.scale(scale, scale);

        // 後側肩甲與高領戰術外套輪廓
        ctx.fillStyle = alphaFill;
        ctx.strokeStyle = alphaStroke;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(-18, 36);
        ctx.lineTo(-16, 16);
        ctx.lineTo(-8, 12);
        ctx.lineTo(-6, 7);
        ctx.lineTo(6, 7);
        ctx.lineTo(8, 12);
        ctx.lineTo(17, 16);
        ctx.lineTo(19, 36);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // V 型領口切線與肩帶細節
        ctx.beginPath();
        ctx.moveTo(-7, 12);
        ctx.lineTo(0, 23);
        ctx.lineTo(7, 12);
        ctx.stroke();

        // 頭部與戰術兜帽稜角輪廓
        ctx.beginPath();
        ctx.moveTo(-8, 5);
        ctx.lineTo(-9, -4);
        ctx.lineTo(-5, -11);
        ctx.lineTo(4, -11);
        ctx.lineTo(9, -4);
        ctx.lineTo(7, 5);
        ctx.lineTo(0, 8);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
    };

    drawBust(x + 48, y + 18, 0.85, 'rgba(255, 255, 255, 0.045)', 'rgba(255, 255, 255, 0.11)');
    drawBust(x + 24, y + 20, 1.0, 'rgba(255, 255, 255, 0.075)', 'rgba(255, 255, 255, 0.18)');
    ctx.restore();
}

// 下半部「幹員 / 武器 / 檔案」統計卡精緻線稿浮水印
function drawStatTileWatermark(ctx, kind, tx, ty) {
    ctx.save();
    const fill = 'rgba(0, 0, 0, 0.055)';
    const stroke = 'rgba(0, 0, 0, 0.11)';
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.2;

    if (kind === 'char') {
        // 戰術幹員側面半身像 + 護目鏡切線
        ctx.beginPath();
        ctx.moveTo(tx + 68, ty + 84);
        ctx.lineTo(tx + 72, ty + 54);
        ctx.lineTo(tx + 84, ty + 47);
        ctx.lineTo(tx + 87, ty + 39);
        ctx.lineTo(tx + 81, ty + 30);
        ctx.lineTo(tx + 84, ty + 18);
        ctx.lineTo(tx + 98, ty + 14);
        ctx.lineTo(tx + 111, ty + 20);
        ctx.lineTo(tx + 113, ty + 36);
        ctx.lineTo(tx + 108, ty + 46);
        ctx.lineTo(tx + 122, ty + 54);
        ctx.lineTo(tx + 126, ty + 84);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // 護目鏡與高領切角線條
        ctx.fillStyle = 'rgba(247, 248, 250, 0.55)';
        drawPolygon(ctx, [
            { x: tx + 87, y: ty + 26 },
            { x: tx + 104, y: ty + 24 },
            { x: tx + 106, y: ty + 30 },
            { x: tx + 88, y: ty + 31 },
        ], 'rgba(247, 248, 250, 0.55)', stroke, 1);
    } else if (kind === 'weapon') {
        // 終末地風格重劍輪廓（帶血槽、斜切護手與握柄）
        ctx.save();
        ctx.translate(tx + 96, ty + 42);
        ctx.rotate(Math.PI / 4);

        // 寬刃與單邊斜尖
        drawPolygon(ctx, [
            { x: -5, y: -38 },
            { x: 5, y: -30 },
            { x: 5, y: 12 },
            { x: -5, y: 12 },
        ], fill, stroke, 1.1);
        // 劍脊血槽
        ctx.beginPath();
        ctx.moveTo(0, -26);
        ctx.lineTo(0, 8);
        ctx.stroke();
        // 戰術雙層護手
        drawPolygon(ctx, [
            { x: -13, y: 11 },
            { x: 13, y: 11 },
            { x: 10, y: 17 },
            { x: -10, y: 17 },
        ], 'rgba(0, 0, 0, 0.08)', stroke, 1.1);
        // 握柄與配重劍首
        ctx.fillRect(-2.5, 17, 5, 13);
        ctx.strokeRect(-2.5, 17, 5, 13);
        drawPolygon(ctx, [
            { x: 0, y: 30 },
            { x: 5, y: 34 },
            { x: 0, y: 38 },
            { x: -5, y: 34 },
        ], fill, stroke, 1);
        ctx.restore();
    } else {
        // 檔案：折角協議資料夾 + 同心圓協議光碟
        ctx.beginPath();
        ctx.arc(tx + 106, ty + 48, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(tx + 106, ty + 48, 12, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(tx + 106, ty + 48, 4, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(247, 248, 250, 0.8)';
        ctx.fill();
        ctx.stroke();

        // 斜疊資料卡頁角
        ctx.fillStyle = 'rgba(0, 0, 0, 0.04)';
        drawPolygon(ctx, [
            { x: tx + 68, y: ty + 20 },
            { x: tx + 96, y: ty + 20 },
            { x: tx + 104, y: ty + 28 },
            { x: tx + 104, y: ty + 74 },
            { x: tx + 68, y: ty + 74 },
        ], 'rgba(0, 0, 0, 0.04)', stroke, 1.1);
        ctx.beginPath();
        ctx.moveTo(tx + 74, ty + 36);
        ctx.lineTo(tx + 95, ty + 36);
        ctx.moveTo(tx + 74, ty + 44);
        ctx.lineTo(tx + 90, ty + 44);
        ctx.moveTo(tx + 74, ty + 52);
        ctx.lineTo(tx + 86, ty + 52);
        ctx.stroke();
    }
    ctx.restore();
}

// 地區建設徽章（四號谷地等高線山谷 / 武陵城門水波）
function drawDomainEmblem(ctx, kind, dx, domY) {
    ctx.save();
    if (kind === 'valley') {
        const fill = 'rgba(130, 165, 42, 0.20)';
        const stroke = 'rgba(108, 142, 28, 0.34)';
        // 徽章外框斜切圓弧
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(dx + 40, domY + 42, 28, Math.PI * 0.9, Math.PI * 2.1);
        ctx.stroke();

        // 協議日輪
        ctx.fillStyle = 'rgba(165, 194, 58, 0.28)';
        ctx.beginPath();
        ctx.arc(dx + 48, domY + 30, 8, 0, Math.PI * 2);
        ctx.fill();

        // 雙重山脊與梯田等高線
        drawPolygon(ctx, [
            { x: dx + 12, y: domY + 66 },
            { x: dx + 31, y: domY + 34 },
            { x: dx + 47, y: domY + 49 },
            { x: dx + 68, y: domY + 26 },
            { x: dx + 72, y: domY + 66 },
        ], fill, stroke, 1.3);

        drawPolygon(ctx, [
            { x: dx + 22, y: domY + 66 },
            { x: dx + 45, y: domY + 44 },
            { x: dx + 72, y: domY + 66 },
        ], 'rgba(130, 165, 42, 0.26)');

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(dx + 16, domY + 60);
        ctx.lineTo(dx + 68, domY + 60);
        ctx.stroke();
    } else if (kind === 'wuling') {
        const fill = 'rgba(38, 148, 168, 0.20)';
        const stroke = 'rgba(28, 126, 145, 0.36)';
        // 外印圓環
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(dx + 41, domY + 42, 27, 0, Math.PI * 2);
        ctx.stroke();

        // 中式飛簷雙層樓閣剪影
        drawPolygon(ctx, [
            { x: dx + 41, y: domY + 17 },
            { x: dx + 56, y: domY + 29 },
            { x: dx + 62, y: domY + 27 },
            { x: dx + 54, y: domY + 34 },
            { x: dx + 28, y: domY + 34 },
            { x: dx + 20, y: domY + 27 },
            { x: dx + 26, y: domY + 29 },
        ], fill, stroke, 1.2);

        drawPolygon(ctx, [
            { x: dx + 25, y: domY + 36 },
            { x: dx + 57, y: domY + 36 },
            { x: dx + 65, y: domY + 43 },
            { x: dx + 59, y: domY + 45 },
            { x: dx + 23, y: domY + 45 },
            { x: dx + 17, y: domY + 43 },
        ], fill, stroke, 1.2);

        // 城門立柱與中央拱門鏤空
        ctx.fillStyle = fill;
        ctx.strokeStyle = stroke;
        ctx.fillRect(dx + 27, domY + 45, 28, 16);
        ctx.strokeRect(dx + 27, domY + 45, 28, 16);
        ctx.fillStyle = 'rgba(243, 246, 247, 0.8)';
        drawRoundedRect(ctx, dx + 36, domY + 49, 10, 12, 4);
        ctx.fill();

        // 下方水波紋線
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(dx + 18, domY + 65);
        ctx.lineTo(dx + 64, domY + 65);
        ctx.moveTo(dx + 25, domY + 69);
        ctx.lineTo(dx + 57, domY + 69);
        ctx.stroke();
    } else {
        const stroke = 'rgba(90, 100, 120, 0.28)';
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.4;
        drawHexagon(ctx, dx + 40, domY + 44, 42, 46);
        ctx.stroke();
        drawHexagon(ctx, dx + 40, domY + 44, 24, 26);
        ctx.stroke();
    }
    ctx.restore();
}

function drawLeftIdentitySection(ctx, lang, base, displayUid, avatarImg) {
    const leftX = 84;
    const dotX = 64;

    // 1. 頭像與玩家基本資訊
    ctx.fillStyle = PALETTE.yellow;
    ctx.fillRect(dotX, 82, 9, 4);

    const avX = leftX;
    const avY = 76;
    const avSize = 110;
    ctx.fillStyle = '#0F1013';
    ctx.fillRect(avX, avY, avSize, avSize);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(avX, avY, avSize, avSize);

    if (avatarImg) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(avX + 3, avY + 3, avSize - 6, avSize - 6);
        ctx.clip();
        drawImageCover(ctx, avatarImg, avX + 3, avY + 3, avSize - 6, avSize - 6);
        ctx.restore();
    } else {
        ctx.fillStyle = '#2A2E36';
        ctx.fillRect(avX + 3, avY + 3, avSize - 6, avSize - 6);
        drawText(ctx, lang, '?', avX + avSize / 2, avY + avSize / 2, 34, '#FFFFFF', 'center', '900');
    }

    // 頭像四角精密標記與右上橘黃棱形徽章
    ctx.strokeStyle = '#E4E7EC';
    ctx.lineWidth = 2;
    const cornerLen = 8;
    const corners = [
        [[avX, avY + cornerLen], [avX, avY], [avX + cornerLen, avY]],
        [[avX + avSize - cornerLen, avY], [avX + avSize, avY], [avX + avSize, avY + cornerLen]],
        [[avX, avY + avSize - cornerLen], [avX, avY + avSize], [avX + cornerLen, avY + avSize]],
        [[avX + avSize - cornerLen, avY + avSize], [avX + avSize, avY + avSize], [avX + avSize, avY + avSize - cornerLen]],
    ];
    for (const [p1, p2, p3] of corners) {
        ctx.beginPath();
        ctx.moveTo(p1[0], p1[1]);
        ctx.lineTo(p2[0], p2[1]);
        ctx.lineTo(p3[0], p3[1]);
        ctx.stroke();
    }

    const badgeCx = avX + avSize - 2;
    const badgeCy = avY + 4;
    drawPolygon(ctx, [
        { x: badgeCx, y: badgeCy - 8 },
        { x: badgeCx + 8, y: badgeCy },
        { x: badgeCx, y: badgeCy + 8 },
        { x: badgeCx - 8, y: badgeCy },
    ], '#E85A24', '#16181C', 1.5);

    const infoX = avX + avSize + 20;
    const playerName = base.name || getText(lang, 'img_unknown_operator', '未知幹員');
    drawTruncatedText(ctx, lang, playerName, infoX, 94, 240, 26, PALETTE.textWhite, 'left', '900');
    const nameMeasured = Math.min(240, ctx.measureText(playerName).width);
    drawEndfieldReticleSymbol(ctx, infoX + nameMeasured + 20, 94, 11, 'rgba(255, 255, 255, 0.72)');
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(infoX + nameMeasured + 36, 94);
    ctx.lineTo(infoX + nameMeasured + 64, 94);
    ctx.stroke();

    // 甦醒日膠囊標籤
    const awakenLabel = getText(lang, 'img_awaken_day', '甦醒日');
    const awakenDate = formatAwakenDate(base.createTime, getText(lang, 'img_unknown', '未知'));
    const pillY = 128;
    setFont(ctx, lang, 11, 'bold');
    const awLabelW = ctx.measureText(awakenLabel).width + 32;
    drawRoundedRect(ctx, infoX, pillY, awLabelW, 22, 3);
    ctx.fillStyle = '#0F1114';
    ctx.fill();
    drawText(ctx, lang, '▶▶', infoX + 6, pillY + 11, 9, PALETTE.yellow, 'left', '900');
    drawText(ctx, lang, awakenLabel, infoX + 25, pillY + 11, 11, '#E0E3E9', 'left', 'bold');

    const dateBoxX = infoX + awLabelW + 4;
    setFont(ctx, lang, 12, 'bold');
    const dateBoxW = Math.max(88, ctx.measureText(awakenDate).width + 18);
    drawRoundedRect(ctx, dateBoxX, pillY, dateBoxW, 22, 3);
    ctx.fillStyle = '#F2F3F5';
    ctx.fill();
    drawText(ctx, lang, awakenDate, dateBoxX + dateBoxW / 2, pillY + 11, 12, '#14161A', 'center', 'bold');

    // UID 列
    drawText(ctx, lang, `UID  ${displayUid}`, infoX, 170, 15, '#B6BCC6', 'left', 'bold');

    // 2. 權限等階與探索等級
    ctx.fillStyle = PALETTE.yellow;
    ctx.fillRect(dotX, 222, 9, 4);

    const drawLevelRow = (y, label, val, isCompass) => {
        // 向量徽章圖示
        const iconCx = leftX + 10;
        if (isCompass) {
            drawExploreBadgeIcon(ctx, iconCx, y, 10, '#D4D8DF');
        } else {
            drawAuthorityBadgeIcon(ctx, iconCx, y, 10, '#D4D8DF');
        }
        drawText(ctx, lang, label, leftX + 30, y, 16, '#E2E5EC', 'left', 'bold');
        drawText(ctx, lang, `${val ?? 0}`, leftX + 305, y, 25, PALETTE.textWhite, 'right', '900');
    };

    drawLevelRow(224, getText(lang, 'img_level', '權限等階'), base.level ?? 0, false);
    drawLevelRow(262, getText(lang, 'img_explore_level', '探索等級'), base.worldLevel ?? 1, true);

    // 3. 主線進度橫幅卡片
    ctx.fillStyle = PALETTE.yellow;
    ctx.fillRect(dotX, 308, 9, 4);

    const storyX = leftX;
    const storyY = 300;
    const storyW = 408;
    const storyH = 88;

    ctx.save();
    drawRoundedRect(ctx, storyX, storyY, storyW, storyH, 6);
    ctx.clip();

    const storyGrad = ctx.createLinearGradient(storyX, storyY, storyX + storyW, storyY + storyH);
    storyGrad.addColorStop(0, '#131519');
    storyGrad.addColorStop(0.55, '#1F2229');
    storyGrad.addColorStop(1, '#2D3139');
    ctx.fillStyle = storyGrad;
    ctx.fillRect(storyX, storyY, storyW, storyH);

    // 右側斜向技術紋理與網點裝飾（呼應遊戲主線圖層）
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 2;
    for (let x = storyX + 220; x < storyX + storyW + 40; x += 18) {
        ctx.beginPath();
        ctx.moveTo(x, storyY);
        ctx.lineTo(x - 45, storyY + storyH);
        ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
    for (let gx = storyX + 250; gx < storyX + storyW - 14; gx += 12) {
        for (let gy = storyY + 14; gy < storyY + storyH - 10; gy += 12) {
            ctx.fillRect(gx, gy, 2, 2);
        }
    }

    // 左側主線多翼結晶徽章
    drawStoryCrestEmblem(ctx, storyX + 38, storyY + 50);

    // 頂部標籤條
    ctx.fillStyle = '#EAECEF';
    ctx.fillRect(storyX + 10, storyY, 134, 15);
    drawText(ctx, lang, 'MAIN STORY // PROGRESS', storyX + 16, storyY + 8, 9, '#16181C', 'left', '900');

    const storyLabel = getText(lang, 'img_main_story', '主線進度');
    const storyTitle = base.mainMission?.description || '—';
    drawText(ctx, lang, storyLabel, storyX + 74, storyY + 34, 12, PALETTE.textLightSub, 'left', 'bold');
    drawTruncatedText(ctx, lang, storyTitle, storyX + 74, storyY + 59, storyW - 92, 20, PALETTE.textWhite, 'left', '900');
    ctx.restore();

    drawRoundedRect(ctx, storyX, storyY, storyW, storyH, 6);
    ctx.strokeStyle = PALETTE.darkBorder;
    ctx.lineWidth = 1.2;
    ctx.stroke();
}

function drawPathOfGlorySection(ctx, lang, achieve, medalImgs, certifyImg) {
    const cardX = 544;
    const cardY = 72;
    const cardW = 652;
    const cardH = 142;
    const leftPanelW = 186;

    const medals = achieve?.achieveMedals || [];
    const darkCount = medals.filter((m) => getEffectiveLevel(m) === 1).length;
    const silverCount = medals.filter((m) => getEffectiveLevel(m) === 2).length;
    const goldCount = medals.filter((m) => getEffectiveLevel(m) >= 3).length;
    const totalCount = achieve?.count ?? (darkCount + silverCount + goldCount);
    const displayMedals = achieve ? buildDisplayMedals(achieve) : new Array(10).fill(null);

    ctx.save();
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 10);
    ctx.clip();

    // 左側淺銀磨砂面板（與參考圖一致）
    const leftGrad = ctx.createLinearGradient(cardX, cardY, cardX + leftPanelW, cardY + cardH);
    leftGrad.addColorStop(0, '#F0F2F5');
    leftGrad.addColorStop(1, '#D5D9E0');
    ctx.fillStyle = leftGrad;
    ctx.fillRect(cardX, cardY, leftPanelW, cardH);

    // 左側等距立方體浮水印與 [><] 工業徽章
    drawPathOfGloryLeftDecor(ctx, cardX, cardY);

    // 左側標題與統計
    drawText(ctx, lang, getText(lang, 'img_achieve', '光榮之路'), cardX + 18, cardY + 52, 16, '#1E2127', 'left', '900');
    drawText(ctx, lang, `${totalCount}`, cardX + 18, cardY + 86, 30, '#14161A', 'left', '900');

    // 銅/銀/金三階小六角計數
    const tiers = [
        { count: darkCount, fill: '#4E545F' },
        { count: silverCount, fill: '#9EA8B8' },
        { count: goldCount, fill: '#E8B830' },
    ];
    tiers.forEach((tier, i) => {
        const tx = cardX + 24 + i * 52;
        const ty = cardY + 120;
        drawHexagon(ctx, tx, ty, 13, 14);
        ctx.fillStyle = tier.fill;
        ctx.fill();
        drawText(ctx, lang, `${tier.count}`, tx + 11, ty, 12, '#343840', 'left', 'bold');
    });

    // 右側深色透明勳章展示背板
    const rightX = cardX + leftPanelW;
    const rightW = cardW - leftPanelW;
    const rightGrad = ctx.createLinearGradient(rightX, cardY, rightX + rightW, cardY + cardH);
    rightGrad.addColorStop(0, '#272A30');
    rightGrad.addColorStop(1, '#14161A');
    ctx.fillStyle = rightGrad;
    ctx.fillRect(rightX, cardY, rightW, cardH);

    // 2x5 巢狀尖頂六角形勳章（複用 achieve.js 排列與 Z-Index）
    const MEDAL_W = 78;
    const MEDAL_H = 78;
    const STEP_X = 65;
    const gridW = 4 * STEP_X + STEP_X / 2 + MEDAL_W;
    const gridStartX = rightX + (rightW - gridW) / 2;
    const Y1 = cardY + 43;
    const Y2 = cardY + 98;
    const drawOrder = [5, 6, 7, 8, 9, 0, 1, 2, 3, 4];

    for (const slotIdx of drawOrder) {
        let cx;
        let cy;
        let medalIdx;
        if (slotIdx < 5) {
            cx = gridStartX + MEDAL_W / 2 + slotIdx * STEP_X;
            cy = Y1;
            medalIdx = slotIdx * 2;
        } else {
            const col = slotIdx - 5;
            cx = gridStartX + MEDAL_W / 2 + STEP_X / 2 + col * STEP_X;
            cy = Y2;
            medalIdx = col * 2 + 1;
        }

        const slotX = cx - MEDAL_W / 2;
        const slotY = cy - MEDAL_H / 2;
        const medal = displayMedals[medalIdx];
        const medalImg = medalImgs[medalIdx];

        if (medalImg) {
            ctx.drawImage(medalImg, slotX, slotY, MEDAL_W, MEDAL_H);
            if (medal?.achievementData?.canCertify && certifyImg) {
                const badgeSize = 24;
                ctx.drawImage(certifyImg, cx - badgeSize / 2, slotY + 2, badgeSize, badgeSize);
            }
        } else {
            ctx.save();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
            ctx.lineWidth = 1.4;
            ctx.setLineDash([4, 4]);
            drawHexagon(ctx, cx, cy, MEDAL_W - 4, MEDAL_H - 4);
            ctx.stroke();
            ctx.restore();
        }
    }
    ctx.restore();

    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 10);
    ctx.strokeStyle = PALETTE.darkBorder;
    ctx.lineWidth = 1.2;
    ctx.stroke();
}

function drawOperatorShowcaseSection(ctx, lang, showcaseChars, charAssets) {
    const cardX = 544;
    const cardY = 224;
    const cardW = 652;
    const cardH = 170;

    ctx.save();
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 10);
    ctx.fillStyle = PALETTE.darkCard;
    ctx.fill();
    ctx.strokeStyle = PALETTE.darkBorder;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // 頂部標題欄
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(cardX + 14, cardY + 28, cardW - 28, 1);
    drawText(ctx, lang, 'I  ENDFIELD', cardX + 18, cardY + 15, 11, '#D5D9E0', 'left', '900');

    drawRoundedRect(ctx, cardX + 102, cardY + 8, 92, 14, 3);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fill();
    drawText(ctx, lang, 'SHOWCASE // 04', cardX + 148, cardY + 15, 8.5, '#C4C9D2', 'center', 'bold');

    // 左側裝飾斜槓與「幹員展示」標題
    const leftAreaX = cardX + 20;
    for (let i = 0; i < 3; i++) {
        const sx = leftAreaX + i * 11;
        drawPolygon(ctx, [
            { x: sx + 4, y: cardY + 50 },
            { x: sx + 10, y: cardY + 50 },
            { x: sx + 6, y: cardY + 58 },
            { x: sx, y: cardY + 58 },
        ], i === 0 ? PALETTE.yellow : 'rgba(255, 255, 255, 0.6)');
    }
    drawTruncatedText(ctx, lang, getText(lang, 'img_operator_showcase', '幹員展示'), leftAreaX, cardY + 76, 142, 14, '#EAECEF', 'left', '900');

    // 雙幹員戰術剪影浮水印
    drawDualOperatorSilhouette(ctx, leftAreaX + 8, cardY + 106);

    // 右側 4 格直式幹員立繪卡片
    const slotW = 108;
    const slotH = 128;
    const slotGap = 11;
    const slotsStartX = cardX + 168;
    const slotY = cardY + 34;

    for (let i = 0; i < 4; i++) {
        const sx = slotsStartX + i * (slotW + slotGap);
        const char = showcaseChars[i];
        const assets = charAssets[i];

        ctx.save();
        drawRoundedRect(ctx, sx, slotY, slotW, slotH, 4);
        ctx.clip();

        if (!char) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
            ctx.fillRect(sx, slotY, slotW, slotH);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
            ctx.setLineDash([4, 4]);
            ctx.lineWidth = 1.2;
            ctx.strokeRect(sx + 1, slotY + 1, slotW - 2, slotH - 2);
            ctx.setLineDash([]);
            drawText(ctx, lang, '—', sx + slotW / 2, slotY + slotH / 2, 18, 'rgba(255,255,255,0.2)', 'center', 'bold');
            ctx.restore();
            continue;
        }

        ctx.fillStyle = '#2B2F37';
        ctx.fillRect(sx, slotY, slotW, slotH);

        if (assets?.portraitImg) {
            drawImageCover(ctx, assets.portraitImg, sx, slotY, slotW, slotH, true);
        }

        // 左上角：職業與屬性微章
        let badgeY = slotY + 5;
        const badgeX = sx + 5;
        const badgeSize = 16;
        if (assets?.profImg) {
            drawRoundedRect(ctx, badgeX, badgeY, badgeSize, badgeSize, 2);
            ctx.fillStyle = 'rgba(32, 35, 42, 0.85)';
            ctx.fill();
            ctx.drawImage(assets.profImg, badgeX + 1.5, badgeY + 1.5, badgeSize - 3, badgeSize - 3);
            badgeY += badgeSize + 2;
        }
        if (assets?.elemImg) {
            const elemKey = char.charData?.property?.key || '';
            drawRoundedRect(ctx, badgeX, badgeY, badgeSize, badgeSize, 2);
            ctx.fillStyle = ELEMENT_COLORS[elemKey] || '#666B75';
            ctx.fill();
            ctx.drawImage(assets.elemImg, badgeX + 1.5, badgeY + 1.5, badgeSize - 3, badgeSize - 3);
        }

        // 底部暗化漸層遮罩
        const grad = ctx.createLinearGradient(0, slotY + slotH - 42, 0, slotY + slotH);
        grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
        grad.addColorStop(1, 'rgba(0, 0, 0, 0.84)');
        ctx.fillStyle = grad;
        ctx.fillRect(sx, slotY + slotH - 42, slotW, 42);

        // 左下：菁英化與潛能圖示
        let iconX = sx + 5;
        if (assets?.evolveImg) {
            ctx.drawImage(assets.evolveImg, iconX, slotY + slotH - 22, 15, 15);
            iconX += 17;
        }
        if ((char.potentialLevel || 0) > 0 && assets?.potentialImg) {
            ctx.drawImage(assets.potentialImg, iconX, slotY + slotH - 22, 15, 15);
        }

        // 右下：等級
        const lvStr = `${char.level ?? 0}`;
        setFont(ctx, lang, 15, '900');
        const lvNumW = ctx.measureText(lvStr).width;
        drawText(ctx, lang, lvStr, sx + slotW - 6, slotY + slotH - 13, 15, '#FFFFFF', 'right', '900');
        drawText(ctx, lang, 'Lv.', sx + slotW - 8 - lvNumW, slotY + slotH - 12, 9.5, '#D0D4DC', 'right', 'bold');

        // 底部稀有度色條
        const rarity = char.charData?.rarity?.value || '4';
        ctx.fillStyle = RARITY_COLORS[rarity] || RARITY_COLORS['3'];
        ctx.fillRect(sx, slotY + slotH - 3.5, slotW, 3.5);
        ctx.restore();
    }

    ctx.restore();
}

function drawWarEchoesBar(ctx, lang, warEchoes) {
    const barX = 544;
    const barY = 402;
    const barW = 652;
    const barH = 40;

    drawRoundedRect(ctx, barX, barY, barW, barH, 8);
    ctx.fillStyle = PALETTE.darkCard;
    ctx.fill();
    ctx.strokeStyle = PALETTE.darkBorder;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    const season = warEchoes?.seasons?.[0] || null;
    const seasonName = season?.name || '—';
    const stars = Number.parseInt(season?.stars, 10) || 0;
    const labelText = getText(lang, 'img_war_echoes', '戰爭迴響');

    drawRoundedRect(ctx, barX + 10, barY + 8, 96, 24, 4);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fill();
    drawTruncatedText(ctx, lang, labelText, barX + 58, barY + 20, 88, 12.5, '#D4D8DF', 'center', 'bold');

    drawTruncatedText(ctx, lang, seasonName, barX + 122, barY + 20, 290, 14.5, PALETTE.textWhite, 'left', 'bold');

    // 右側評價狀態
    const ratingBoxW = 132;
    const ratingBoxX = barX + barW - ratingBoxW - 10;
    drawRoundedRect(ctx, ratingBoxX, barY + 7, ratingBoxW, 26, 4);
    ctx.fillStyle = stars > 0 ? 'rgba(244, 210, 22, 0.14)' : 'rgba(255, 255, 255, 0.05)';
    ctx.fill();

    if (stars > 0) {
        const suffix = season?.allPlusTasks ? ' +' : '';
        drawText(ctx, lang, `★  ${stars}${suffix}`, ratingBoxX + ratingBoxW / 2 - 8, barY + 20, 13.5, PALETTE.yellow, 'center', '900');
    } else {
        drawText(ctx, lang, getText(lang, 'img_no_rating', '尚無評價'), ratingBoxX + ratingBoxW / 2 - 10, barY + 20, 12, '#8F96A3', 'center', 'bold');
    }
    drawEndfieldReticleSymbol(ctx, barX + barW - 26, barY + 20, 9.5, stars > 0 ? PALETTE.yellow : '#8F96A3');
}

function drawLowerLeftCollectionAndDomains(ctx, lang, base, domains) {
    const leftX = 84;
    const dotX = 64;

    // 1. 幹員 / 武器 / 檔案 三格統計卡片
    const stats = [
        { label: getText(lang, 'img_operator', '幹員'), val: base.charNum ?? 0, kind: 'char' },
        { label: getText(lang, 'img_weapon', '武器'), val: base.weaponNum ?? 0, kind: 'weapon' },
        { label: getText(lang, 'img_files', '檔案'), val: base.docNum ?? 0, kind: 'doc' },
    ];
    const tileW = 128;
    const tileH = 82;
    const tileGap = 12;

    stats.forEach((item, i) => {
        const tx = leftX + i * (tileW + tileGap);
        const ty = 474;

        ctx.save();
        drawRoundedRect(ctx, tx, ty, tileW, tileH, 4);
        ctx.clip();

        const grad = ctx.createLinearGradient(tx, ty, tx + tileW, ty + tileH);
        grad.addColorStop(0, '#F7F8FA');
        grad.addColorStop(1, '#DCDFE5');
        ctx.fillStyle = grad;
        ctx.fillRect(tx, ty, tileW, tileH);

        // 右側高精細線稿浮水印
        drawStatTileWatermark(ctx, item.kind, tx, ty);

        drawText(ctx, lang, `${item.val}`, tx + 14, ty + 30, 30, PALETTE.textDark, 'left', '900');
        ctx.fillStyle = '#3B404A';
        ctx.fillRect(tx + 14, ty + 59, 4, 4);
        drawTruncatedText(ctx, lang, item.label, tx + 23, ty + 61, tileW - 30, 12.5, '#4A4F5A', 'left', 'bold');
        ctx.restore();

        drawRoundedRect(ctx, tx, ty, tileW, tileH, 4);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.08)';
        ctx.lineWidth = 1;
        ctx.stroke();
    });

    // 2. 地區建設概況
    ctx.fillStyle = PALETTE.yellow;
    ctx.fillRect(dotX, 581, 9, 4);
    drawText(ctx, lang, getText(lang, 'img_domain_overview', '地區建設概況'), leftX, 583, 14.5, '#252830', 'left', '900');

    const visibleDomains = Array.isArray(domains) ? domains.slice(0, 3) : [];
    const totalW = 408;
    const domY = 602;
    const domH = 88;
    const domGap = 12;

    if (visibleDomains.length === 0) {
        drawRoundedRect(ctx, leftX, domY, totalW, domH, 4);
        ctx.fillStyle = PALETTE.lightCard;
        ctx.fill();
        ctx.strokeStyle = PALETTE.lightBorder;
        ctx.stroke();
        drawText(ctx, lang, '—', leftX + totalW / 2, domY + domH / 2, 18, PALETTE.textDarkSub, 'center', 'bold');
        return;
    }

    const domW = (totalW - domGap * (visibleDomains.length - 1)) / visibleDomains.length;
    const lvLabel = getText(lang, 'img_domain_level', '等級');

    visibleDomains.forEach((dom, idx) => {
        const dx = leftX + idx * (domW + domGap);
        const isValley = dom.domainId === 'domain_1' || idx === 0;
        const isWuling = dom.domainId === 'domain_2' || idx === 1;

        ctx.save();
        drawRoundedRect(ctx, dx, domY, domW, domH, 4);
        ctx.clip();

        const grad = ctx.createLinearGradient(dx, domY, dx + domW, domY + domH);
        if (isValley) {
            grad.addColorStop(0, '#E7EED2');
            grad.addColorStop(1, '#F5F6F2');
        } else if (isWuling) {
            grad.addColorStop(0, '#D7ECF0');
            grad.addColorStop(1, '#F3F6F7');
        } else {
            grad.addColorStop(0, '#E1E5ED');
            grad.addColorStop(1, '#F4F5F7');
        }
        ctx.fillStyle = grad;
        ctx.fillRect(dx, domY, domW, domH);

        // 左側區域專屬徽章浮水印
        const domKind = isValley ? 'valley' : isWuling ? 'wuling' : 'other';
        drawDomainEmblem(ctx, domKind, dx, domY);

        const textAnchorX = dx + Math.min(82, domW * 0.44);
        drawText(ctx, lang, lvLabel, textAnchorX, domY + 26, 11, '#5D636F', 'left', 'bold');
        drawText(ctx, lang, `${dom.level ?? 0}`, textAnchorX + 32, domY + 29, 27, PALETTE.textDark, 'left', '900');
        drawTruncatedText(ctx, lang, dom.name || '—', textAnchorX, domY + 62, domW - (textAnchorX - dx) - 10, 14, '#2C313A', 'left', 'bold');
        ctx.restore();

        drawRoundedRect(ctx, dx, domY, domW, domH, 4);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.08)';
        ctx.lineWidth = 1;
        ctx.stroke();
    });
}

function drawLowerRightDailyPanels(ctx, lang, detail, totalTrchestCount, totalPuzzleCount) {
    const { dungeon, dailyMission, weeklyMission, bpSystem, spaceShip } = detail;

    // 1. 即時資訊 / 理智面板
    const sanX = 544;
    const sanY = 474;
    const sanW = 292;
    const sanH = 216;

    drawRoundedRect(ctx, sanX, sanY, sanW, sanH, 6);
    ctx.fillStyle = PALETTE.lightCard;
    ctx.fill();
    ctx.strokeStyle = PALETTE.lightBorder;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.fillStyle = PALETTE.yellow;
    ctx.fillRect(sanX, sanY + 14, 4, 22);
    drawDecoratedTitle(ctx, lang, getText(lang, 'img_realtime_info', '即時資訊'), sanX + 18, sanY + 26, 13, 20, PALETTE.textDark, PALETTE.bracketMuted);

    const curStamina = dungeon ? (Number.parseInt(dungeon.curStamina, 10) || 0) : 0;
    const maxStamina = dungeon ? (Number.parseInt(dungeon.maxStamina, 10) || 0) : 0;
    const curStr = `${curStamina}`;
    setFont(ctx, lang, 48, '900');
    const curW = ctx.measureText(curStr).width;
    drawText(ctx, lang, curStr, sanX + 22, sanY + 80, 48, PALETTE.textDark, 'left', '900');
    drawText(ctx, lang, `/ ${maxStamina}`, sanX + 28 + curW, sanY + 90, 17, PALETTE.textDarkSub, 'left', 'bold');

    let recoveryText = getText(lang, 'img_stamina_maxed', '已達上限');
    let isMaxed = curStamina >= maxStamina && maxStamina > 0;
    if (curStamina < maxStamina && dungeon?.maxTs) {
        const secondsLeft = Number.parseInt(dungeon.maxTs, 10) - Math.floor(Date.now() / 1000);
        if (secondsLeft > 0) {
            const h = Math.floor(secondsLeft / 3600);
            const m = Math.floor((secondsLeft % 3600) / 60);
            recoveryText = `${getText(lang, 'img_recovery_time', '恢復時間')} : ${h}h ${m}m`;
            isMaxed = false;
        } else {
            isMaxed = true;
        }
    }

    drawText(ctx, lang, recoveryText, sanX + 22, sanY + 124, 12.5, isMaxed ? PALETTE.greenDeep : PALETTE.textDarkSub, 'left', 'bold');
    drawTechBar(ctx, sanX + 22, sanY + 140, sanW - 44, 10, curStamina, maxStamina, PALETTE.yellow);

    // 底部補充數據列：總控中樞 / 儲藏箱 / 謎質（完整保留舊版統計資訊）
    ctx.fillStyle = '#E0E3E9';
    ctx.fillRect(sanX + 18, sanY + 166, sanW - 36, 1);

    const controlCenter = spaceShip?.rooms?.find((r) => r.type === 0);
    const miniItems = [
        { label: getText(lang, 'img_control_center', '總控中樞'), val: `Lv.${controlCenter?.level ?? '—'}` },
        { label: getText(lang, 'img_storage', '儲藏箱'), val: `${totalTrchestCount}` },
        { label: getText(lang, 'img_puzzle', '謎質'), val: `${totalPuzzleCount}` },
    ];
    const colW = (sanW - 36) / 3;
    miniItems.forEach((m, i) => {
        const mx = sanX + 18 + i * colW + colW / 2;
        drawTruncatedText(ctx, lang, m.label, mx, sanY + 182, colW - 6, 10.5, PALETTE.textDarkSub, 'center', 'bold');
        drawText(ctx, lang, m.val, mx, sanY + 200, 13, PALETTE.textDark, 'center', '900');
    });

    // 2. 系統任務面板
    const taskX = 852;
    const taskY = 474;
    const taskW = 344;
    const taskH = 216;

    drawRoundedRect(ctx, taskX, taskY, taskW, taskH, 6);
    ctx.fillStyle = PALETTE.lightCard;
    ctx.fill();
    ctx.strokeStyle = PALETTE.lightBorder;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    drawDecoratedTitle(ctx, lang, getText(lang, 'img_system_mission', '系統任務'), taskX + 20, taskY + 26, 13, 20, PALETTE.textDark, PALETTE.bracketMuted);

    const tasks = [
        {
            label: getText(lang, 'img_activity', '活躍度'),
            progress: dailyMission?.dailyActivation ?? 0,
            max: dailyMission?.maxDailyActivation ?? 100,
            color: PALETTE.yellow,
        },
        {
            label: getText(lang, 'img_weekly', '每周事務'),
            progress: weeklyMission?.score ?? 0,
            max: weeklyMission?.total ?? 10,
            color: PALETTE.green,
        },
        {
            label: getText(lang, 'img_bp', '通行證'),
            progress: bpSystem?.curLevel ?? 0,
            max: bpSystem?.maxLevel ?? 60,
            color: PALETTE.passAccent,
        },
    ];

    tasks.forEach((task, index) => {
        const rowY = taskY + 66 + index * 52;
        drawTruncatedText(ctx, lang, task.label, taskX + 22, rowY, 180, 13.5, PALETTE.textDark, 'left', 'bold');
        drawText(ctx, lang, `${task.progress} / ${task.max}`, taskX + taskW - 22, rowY, 13.5, PALETTE.textDark, 'right', '900');
        drawTechBar(ctx, taskX + 22, rowY + 13, taskW - 44, 10, task.progress, task.max, task.color);
    });
}

function drawFooter(ctx, lang, displayUid, botName) {
    const lineY = 712;
    ctx.fillStyle = '#C4C8D0';
    ctx.fillRect(64, lineY, CANVAS_W - 128, 1);

    // 參考圖底部的工業分段刻度
    ctx.fillStyle = '#9EA4AE';
    [180, 390, 620, 860, 1090].forEach((sx) => {
        ctx.fillRect(sx, lineY - 1, 32, 3);
    });

    drawText(ctx, lang, `ANCHOR POINT  ▶▶▶   UID: ${displayUid}`, 84, 734, 11, '#757B86', 'left', 'bold');
    drawText(ctx, lang, botName, 1196, 734, 12, 'rgba(79, 79, 82, 0.55)', 'right', 'bold');
}

// ==========================================
// 核心：生成個人資料圖片
// ==========================================
async function generateProfileImage(detail, user, lang = 'zh_Hant') {
    const safeDetail = detail || {};
    const base = safeDetail.base || {};
    const achieve = safeDetail.achieve || null;
    const domain = Array.isArray(safeDetail.domain) ? safeDetail.domain : [];
    const warEchoes = safeDetail.warEchoes || null;

    let totalTrchestCount = 0;
    let totalPuzzleCount = 0;
    for (const d of domain) {
        if (!Array.isArray(d?.collections)) continue;
        for (const c of d.collections) {
            totalTrchestCount += (c.trchestCount || 0);
            totalPuzzleCount += (c.puzzleCount || 0);
        }
    }

    const displayUid = user?.uid || base.roleId || '—';
    const serverName = base.serverName || SERVER_ID_TO_NAME[user?.serverId] || '';
    const botName = getText(lang, 'bot_name', '終末地簽到小助手');

    // 預先併發載入頭像、10 枚展示勳章、4 位展示幹員立繪與徽章資源
    const displayMedals = achieve ? buildDisplayMedals(achieve) : new Array(10).fill(null);
    const hasCertifyMedal = displayMedals.some((m) => m?.achievementData?.canCertify);
    const showcaseChars = resolveShowcaseChars(safeDetail);
    const professionIcons = await getProfessionIcons();

    const fallbackAvatarPath = path.resolve(__dirname, '../../avatar.png');
    const avatarPromise = (async () => {
        if (base.avatarUrl) {
            const img = await loadCachedImage(base.avatarUrl).catch(() => null);
            if (img) return img;
        }
        if (fs.existsSync(fallbackAvatarPath)) {
            return loadCachedImage(fallbackAvatarPath).catch(() => null);
        }
        return null;
    })();

    const medalPromises = displayMedals.map((medal) => {
        const iconUrl = getMedalIconUrl(medal);
        return iconUrl ? loadCachedImage(iconUrl).catch(() => null) : Promise.resolve(null);
    });

    const certifyPromise = hasCertifyMedal
        ? loadCachedImage(CERTIFY_BADGE_URL).catch(() => null)
        : Promise.resolve(null);

    const charPromises = showcaseChars.map(async (char) => {
        const portraitUrl = char.charData?.avatarRtUrl || char.charData?.avatarSqUrl || '';
        const profKey = char.charData?.profession?.key || '';
        const elemKey = char.charData?.property?.key || char.charData?.skills?.[0]?.property?.key || '';
        const evolvePhase = Math.max(0, Math.min(4, Number.parseInt(char.evolvePhase, 10) || 0));
        const potLevel = Math.max(0, Math.min(5, Number.parseInt(char.potentialLevel, 10) || 0));

        const evolvePath = path.resolve(__dirname, `../../assets/images/character/evolve_${evolvePhase}.png`);
        const potPath = path.resolve(__dirname, `../../assets/images/character/potential_${potLevel}.png`);

        const [portraitImg, profImg, elemImg, evolveImg, potentialImg] = await Promise.all([
            portraitUrl ? loadCachedImage(portraitUrl).catch(() => null) : Promise.resolve(null),
            loadWhiteIcon(professionIcons[profKey] || ''),
            loadWhiteIcon(ELEMENT_ICONS[elemKey] || ''),
            loadCachedImage(evolvePath).catch(() => null),
            potLevel > 0 ? loadCachedImage(potPath).catch(() => null) : Promise.resolve(null),
        ]);
        return { portraitImg, profImg, elemImg, evolveImg, potentialImg };
    });

    const [avatarImg, medalImgs, certifyImg, charAssets] = await Promise.all([
        avatarPromise,
        Promise.all(medalPromises),
        certifyPromise,
        Promise.all(charPromises),
    ]);

    const canvas = createCanvas(CANVAS_W * RENDER_SCALE, CANVAS_H * RENDER_SCALE);
    const ctx = canvas.getContext('2d');
    ctx.scale(RENDER_SCALE, RENDER_SCALE);

    drawBackgroundAndHeader(ctx, lang, serverName);
    drawLeftIdentitySection(ctx, lang, base, displayUid, avatarImg);
    drawPathOfGlorySection(ctx, lang, achieve, medalImgs, certifyImg);
    drawOperatorShowcaseSection(ctx, lang, showcaseChars, charAssets);
    drawWarEchoesBar(ctx, lang, warEchoes);
    drawLowerLeftCollectionAndDomains(ctx, lang, base, domain);
    drawLowerRightDailyPanels(ctx, lang, safeDetail, totalTrchestCount, totalPuzzleCount);
    drawFooter(ctx, lang, displayUid, botName);

    return canvas.toBuffer('image/png');
}

// ==========================================
// Discord 指令執行模塊
// ==========================================
module.exports = {
    data: new SlashCommandBuilder()
        .setName('profile')
        .setDescription('查詢玩家個人資料 / View player profile')
        .setIntegrationTypes([ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall])
        .setContexts([InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel]),

    async execute(interaction) {
        await interaction.deferReply({ ephemeral: false });

        let lang = 'zh_Hant';
        try {
            const discordId = interaction.user.id;
            const user = await User.findByPk(discordId);
            lang = user?.language || 'zh_Hant';
            if (user?.serverId === '1' || user?.serverId === '57') {
                lang = 'zh_Hans';
            }

            if (!user) {
                const embed = new EmbedBuilder()
                    .setColor(EMBED_COLOR)
                    .setTitle(t(lang, 'not_bound_title'))
                    .setDescription(t(lang, 'not_bound_desc'))
                    .setTimestamp();
                return interaction.editReply({ embeds: [embed] });
            }

            const result = await getCardDetail(user);

            if (!result.success) {
                const embed = new EmbedBuilder()
                    .setColor(EMBED_COLOR)
                    .setTitle(t(lang, 'query_failed_title'))
                    .setDescription(result.message)
                    .setTimestamp();
                return interaction.editReply({ embeds: [embed] });
            }

            const imageBuffer = await generateProfileImage(result.detail, user, lang);
            const attachment = new AttachmentBuilder(imageBuffer, { name: 'endfield_profile.png' });

            const authorName = typeof t(lang, 'profile_title') === 'function'
                ? t(lang, 'profile_title')(result.detail.base.name)
                : `${result.detail.base.name} 的數據報告`;

            const embed = new EmbedBuilder()
                .setColor(0xF4D216)
                .setAuthor({
                    name: authorName,
                    iconURL: interaction.user.displayAvatarURL(),
                })
                .setImage('attachment://endfield_profile.png')
                .setFooter({ text: t(lang, 'bot_name') })
                .setTimestamp();

            await interaction.editReply({
                embeds: [embed],
                files: [attachment],
            });
        } catch (error) {
            console.error('[profile]', error);
            const embed = new EmbedBuilder()
                .setColor(EMBED_COLOR)
                .setTitle(t(lang, 'error_title'))
                .setDescription(t(lang, 'error_query'))
                .setTimestamp();
            await interaction.editReply({ embeds: [embed] });
        }
    },
    _generateProfileImage: generateProfileImage,
};
