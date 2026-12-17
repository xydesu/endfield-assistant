const {
    SlashCommandBuilder,
    EmbedBuilder,
    AttachmentBuilder,
    ApplicationIntegrationType,
    InteractionContextType,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
} = require('discord.js');
const { createCanvas, loadImage } = require('canvas');
const path = require('path');
const fs = require('fs');
const User = require('../../models/User');
const { getIndieHardDetail } = require('../../utils/attendance');
const { EMBED_COLOR } = require('../../utils/constants');
const { t } = require('../../utils/i18n');
const { ELEMENT_ICONS, ELEMENT_COLORS, RARITY_COLORS } = require('../../utils/operatorEnums');
const { ensureFontsRegistered, getFontFamily } = require('../../utils/fonts');
const { LruCache, loadCachedImage: loadHttpCachedImage } = require('../../utils/httpCache');

// 儲存各使用者面板的互動狀態，防呆並定時清理
const monumentViewState = new Map();
const MONUMENT_VIEW_TTL_MS = 10 * 60 * 1000; // 面板會話最大生存時間 (10 分鐘)
const MONUMENT_COMPONENT_LIFETIME_MS = 60 * 1000; // 按鈕與選單等組件有效時間 (60 秒)
const MAX_CACHED_MONUMENT_VIEWS = 500; // 記憶體中最大快取面板數量

// 全局有限圖片快取，避免重複下載並限制記憶體上限
const imageCache = new LruCache(250, 30 * 60 * 1000);

async function loadCachedImage(url) {
    if (!url) return null;
    const img = await loadHttpCachedImage(url, { cache: imageCache });
    if (!img) {
        console.error(`[Canvas] ⚠️ 載入圖片失敗: ${url}`);
    }
    return img;
}

ensureFontsRegistered();

const colors = {
    bgTop: '#1A1C22',
    bgMid: '#23262E',
    bgBottom: '#13151A',
    grid: 'rgba(255, 255, 255, 0.03)',
    panelBg: 'rgba(18, 20, 26, 0.78)',
    panelBgDim: 'rgba(14, 16, 21, 0.58)',
    headerBg: 'rgba(255, 255, 255, 0.06)',
    border: 'rgba(255, 255, 255, 0.13)',
    borderDim: 'rgba(255, 255, 255, 0.07)',
    borderStrong: 'rgba(255, 255, 255, 0.26)',
    yellow: '#F4D216',
    crimson: '#E53935',
    black: '#11131A',
    badgeBg: '#11131A',
    textMain: '#F3F5F8',
    textSub: '#9AA1B2',
    textLight: '#646B7A',
    progressBg: 'rgba(255, 255, 255, 0.14)',
    green: '#4ADE80',
    red: '#F87171',
};

function getText(lang, key, fallback) {
    const translated = t(lang, key);
    return translated === key ? fallback : translated;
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

function drawRoundedRect(ctx, x, y, width, height, radius, fill, stroke) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
    if (fill) ctx.fill();
    if (stroke) ctx.stroke();
}

function getHexagonPoints(cx, cy, radius, pointyTop = true) {
    const offset = pointyTop ? -Math.PI / 2 : 0;
    const pts = [];
    for (let i = 0; i < 6; i++) {
        const angle = offset + (i * Math.PI) / 3;
        pts.push({
            x: cx + radius * Math.cos(angle),
            y: cy + radius * Math.sin(angle),
        });
    }
    return pts;
}

function drawImageCover(ctx, img, x, y, w, h) {
    const imgRatio = img.width / img.height;
    const boxRatio = w / h;
    let sx = 0;
    let sy = 0;
    let sw = img.width;
    let sh = img.height;
    if (imgRatio > boxRatio) {
        sw = img.height * boxRatio;
        sx = (img.width - sw) / 2;
    } else if (imgRatio < boxRatio) {
        sh = img.width / boxRatio;
        sy = (img.height - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function drawClockIcon(ctx, cx, cy, radius, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx, cy - radius * 0.55);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + radius * 0.45, cy + radius * 0.25);
    ctx.stroke();
    ctx.restore();
}

function drawCheckIcon(ctx, cx, cy, size, color, lineWidth = 1.8) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - size * 0.45, cy + size * 0.05);
    ctx.lineTo(cx - size * 0.1, cy + size * 0.4);
    ctx.lineTo(cx + size * 0.5, cy - size * 0.35);
    ctx.stroke();
    ctx.restore();
}

function drawDiamondMark(ctx, cx, cy, r, fill, stroke = null, lineWidth = 1) {
    drawPolygon(ctx, [
        { x: cx, y: cy - r },
        { x: cx + r, y: cy },
        { x: cx, y: cy + r },
        { x: cx - r, y: cy },
    ], fill, stroke, lineWidth);
}

function drawTriangleMark(ctx, cx, cy, radius, fill, stroke = null, lineWidth = 1.5) {
    const h = radius * 0.866;
    drawPolygon(ctx, [
        { x: cx, y: cy - radius },
        { x: cx + h, y: cy + radius * 0.6 },
        { x: cx - h, y: cy + radius * 0.6 },
    ], fill, stroke, lineWidth);
}

function drawLeftTelemetryTicks(ctx, height) {
    ctx.save();
    const startY = 58;
    const endY = height - 42;
    const step = 6;
    const total = Math.max(1, endY - startY);
    for (let y = startY; y <= endY; y += step) {
        const p = (y - startY) / total;
        let fill = 'rgba(255, 255, 255, 0.15)';
        let w = 4;
        if (p >= 0.27 && p <= 0.36) {
            fill = colors.crimson;
            w = 6;
        } else if (p > 0.36 && p <= 0.42) {
            fill = colors.yellow;
            w = 6;
        } else if (p >= 0.68 && p <= 0.77) {
            fill = colors.crimson;
            w = 5;
        } else if (p >= 0.49 && p <= 0.52) {
            fill = 'rgba(255, 255, 255, 0.48)';
            w = 5;
        }
        ctx.fillStyle = fill;
        ctx.fillRect(14, y, w, 2.5);
    }
    ctx.restore();
}

function drawAgonyTogglePill(ctx, lang, rightX, centerY, isHard) {
    ctx.save();
    const family = getFontFamily(lang);
    const labelText = getText(lang, 'monument_agony', '苦難');
    ctx.font = `bold 11px "${family}"`;
    const labelW = Math.ceil(ctx.measureText(labelText).width);

    const segW = 36;
    const segH = 20;
    const segGap = 4;
    const leftPad = 24;
    const midGap = 10;
    const rightPad = 5;
    const pillW = leftPad + labelW + midGap + segW * 2 + segGap + rightPad;
    const pillH = 28;
    const x = rightX - pillW;
    const y = centerY - pillH / 2;

    ctx.fillStyle = 'rgba(12, 14, 19, 0.85)';
    ctx.strokeStyle = isHard ? 'rgba(229, 57, 53, 0.55)' : 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, x, y, pillW, pillH, 14, true, true);

    drawDiamondMark(ctx, x + 13, centerY, 4.5, isHard ? colors.crimson : 'rgba(255, 255, 255, 0.35)');
    drawText(ctx, lang, labelText, x + leftPad, centerY, 11, isHard ? '#FCA5A5' : colors.textSub, 'left', 'bold');

    const onX = x + leftPad + labelW + midGap;
    const offX = onX + segW + segGap;
    const segY = centerY - segH / 2;

    if (isHard) {
        ctx.fillStyle = '#F3F5F8';
        drawRoundedRect(ctx, onX, segY, segW, segH, 10, true, false);
        drawText(ctx, lang, 'ON', onX + segW / 2, centerY, 10, '#11131A', 'center', '900');
        drawText(ctx, lang, 'OFF', offX + segW / 2, centerY, 10, 'rgba(255, 255, 255, 0.32)', 'center', 'bold');
    } else {
        drawText(ctx, lang, 'ON', onX + segW / 2, centerY, 10, 'rgba(255, 255, 255, 0.32)', 'center', 'bold');
        ctx.fillStyle = '#E2E6EE';
        drawRoundedRect(ctx, offX, segY, segW, segH, 10, true, false);
        drawText(ctx, lang, 'OFF', offX + segW / 2, centerY, 10, '#11131A', 'center', '900');
    }
    ctx.restore();
}

async function drawPropertyIcon(ctx, x, y, size, propKey) {
    ctx.save();
    
    // 從 operatorEnums 取得屬性的官方背景顏色
    const bgColor = ELEMENT_COLORS[propKey] || '#888888';
    
    ctx.fillStyle = bgColor;
    drawRoundedRect(ctx, x, y, size, size, 1.5, true, false);
    
    // 從快取中加載官方屬性圖標並利用臨時畫布將灰色圖標染成純白色
    const iconUrl = ELEMENT_ICONS[propKey];
    if (iconUrl) {
        const iconImg = await loadCachedImage(iconUrl);
        if (iconImg) {
            const iconSize = size - 2;
            const tempCanvas = createCanvas(iconSize, iconSize);
            const tempCtx = tempCanvas.getContext('2d');
            
            tempCtx.drawImage(iconImg, 0, 0, iconSize, iconSize);
            tempCtx.globalCompositeOperation = 'source-in';
            tempCtx.fillStyle = '#FFFFFF';
            tempCtx.fillRect(0, 0, iconSize, iconSize);
            
            ctx.drawImage(tempCanvas, x + 1, y + 1);
        }
    }
    
    ctx.restore();
}

const potentialImagesCache = new Map();

async function getPotentialImage(level) {
    if (potentialImagesCache.has(level)) {
        return potentialImagesCache.get(level);
    }
    const imgPath = path.resolve(__dirname, `../../assets/images/operators/Potential_${level}.png`);
    if (fs.existsSync(imgPath)) {
        try {
            const img = await loadImage(imgPath);
            potentialImagesCache.set(level, img);
            return img;
        } catch (e) {
            console.error(`[monument] ⚠️ 載入本地潛能圖片失敗: Potential_${level}.png`, e.message);
        }
    }
    return null;
}



function drawText(ctx, lang, text, x, y, size, color, align = 'left', weight = 'normal', italic = false) {
    const fontStyle = italic ? 'italic ' : '';
    const family = getFontFamily(lang);
    ctx.fillStyle = color;
    ctx.font = `${fontStyle}${weight} ${size}px "${family}"`;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
}

// 備用金色六角形徽章 (若未加載到網路蝕刻章圖片時使用)
function drawGoldBadge(ctx, lang, x, y, size) {
    const points = getHexagonPoints(x, y, size, true);
    drawPolygon(ctx, points, '#1A1D24', colors.yellow, 2);
    const innerPoints = getHexagonPoints(x, y, size - 4, true);
    drawPolygon(ctx, innerPoints, null, 'rgba(244, 210, 22, 0.55)', 1);
    drawDiamondMark(ctx, x, y, size * 0.32, colors.yellow);
}

// 繪製關卡難度的通關狀態 Badge
function drawPassBadge(ctx, lang, isPass, x, y, isLocked = false) {
    const family = getFontFamily(lang);
    ctx.save();
    ctx.textBaseline = 'middle';
    ctx.font = `bold 11px "${family}"`;
    ctx.textAlign = 'center';

    const text = isPass
        ? getText(lang, 'img_monument_pass', '已通關')
        : (isLocked ? getText(lang, 'monument_locked', '未解鎖') : getText(lang, 'img_monument_not_pass', '未通關'));

    const bw = 78;
    const bh = 23;
    const slant = 6;

    let bgFill = 'rgba(255, 255, 255, 0.06)';
    let borderStroke = 'rgba(255, 255, 255, 0.14)';
    let textFill = '#9AA1B2';

    if (isPass) {
        bgFill = 'rgba(74, 222, 128, 0.14)';
        borderStroke = 'rgba(74, 222, 128, 0.55)';
        textFill = colors.green;
    } else if (isLocked) {
        bgFill = 'rgba(255, 255, 255, 0.03)';
        borderStroke = 'rgba(255, 255, 255, 0.08)';
        textFill = '#5E6573';
    }

    drawPolygon(ctx, [
        { x: x - bw / 2 + slant, y: y - bh / 2 },
        { x: x + bw / 2, y: y - bh / 2 },
        { x: x + bw / 2 - slant, y: y + bh / 2 },
        { x: x - bw / 2, y: y + bh / 2 },
    ], bgFill, borderStroke, 1);

    ctx.fillStyle = textFill;
    ctx.fillText(text, x, y);
    ctx.restore();
}

const ROMAN_NUMERALS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

function toRomanNumeral(num) {
    const n = Number(num);
    if (Number.isInteger(n) && n >= 1 && n < ROMAN_NUMERALS.length) {
        return ROMAN_NUMERALS[n];
    }
    return String(num ?? '');
}

function isStageLadderGroup(group) {
    if (!group) return false;
    if (group.seriesType === 'INDIE_HARD_SERIES_TYPE_STAGE_LADDER') return true;
    const dgs = group.dungeonGroups || [];
    return dgs.some(dg => Array.isArray(dg?.dungeons) && dg.dungeons.length > 0 && !dg.normalDungeon && !dg.hardDungeon);
}

function computeGroupStats(group) {
    let totalPass = 0;
    let totalCount = 0;
    const dgs = group?.dungeonGroups || [];

    if (isStageLadderGroup(group)) {
        dgs.forEach(d => {
            const list = Array.isArray(d?.dungeons) ? d.dungeons : [];
            list.forEach(dun => {
                totalCount++;
                if (dun?.isPass) totalPass++;
            });
        });
    } else {
        dgs.forEach(d => {
            if (d?.normalDungeon) {
                totalCount++;
                if (d.normalDungeon.isPass) totalPass++;
            }
            if (d?.hardDungeon) {
                totalCount++;
                if (d.hardDungeon.isPass) totalPass++;
            }
        });
    }
    return { totalPass, totalCount };
}

function computeTotalMonumentStats(groups) {
    let totalPass = 0;
    let totalCount = 0;
    (groups || []).forEach(g => {
        const stats = computeGroupStats(g);
        totalPass += stats.totalPass;
        totalCount += stats.totalCount;
    });
    return {
        totalPass,
        totalCount,
        isAllCleared: totalCount > 0 && totalPass === totalCount,
    };
}

function getStageLadderMeta(group) {
    const dgs = group?.dungeonGroups || [];
    const levelSet = new Set();
    const keyLevels = new Set();
    let passedStages = 0;
    let totalStages = 0;

    dgs.forEach(dg => {
        if (Array.isArray(dg?.keyDifficultyLevels)) {
            dg.keyDifficultyLevels.forEach(lv => {
                const n = Number(lv);
                if (Number.isInteger(n)) keyLevels.add(n);
            });
        }
        const list = Array.isArray(dg?.dungeons) ? dg.dungeons : [];
        list.forEach(dun => {
            totalStages++;
            if (dun?.isPass) passedStages++;
            const lv = Number(dun?.difficultyLevel);
            if (Number.isInteger(lv)) {
                levelSet.add(lv);
                if (dun?.bestRecord) keyLevels.add(lv);
            }
        });
    });

    const levels = Array.from(levelSet).sort((a, b) => a - b);
    const tierSummaries = levels.map(lv => {
        const entries = dgs.map(dg => {
            const dun = (dg?.dungeons || []).find(item => Number(item?.difficultyLevel) === lv) || null;
            return { dungeonGroup: dg, dungeon: dun };
        });
        const passCount = entries.filter(e => e.dungeon?.isPass).length;
        const totalCount = dgs.length;
        const hasRecord = entries.some(e => e.dungeon?.isPass && e.dungeon?.bestRecord);
        const anyUnlocked = entries.some(e => e.dungeon?.isUnlocked);
        const bestTimes = entries
            .map(e => (e.dungeon?.isPass && e.dungeon?.bestRecord?.passTs != null ? formatPassTime(e.dungeon.bestRecord.passTs) : null))
            .filter(Boolean);

        return {
            level: lv,
            roman: toRomanNumeral(lv),
            isKeyLevel: keyLevels.has(lv),
            passCount,
            totalCount,
            hasRecord,
            anyUnlocked,
            bestTimes,
            entries,
        };
    });

    let defaultLevel = levels[0] ?? 1;
    const passedWithRecord = tierSummaries.filter(t => t.passCount > 0 && t.hasRecord);
    if (passedWithRecord.length > 0) {
        defaultLevel = passedWithRecord[passedWithRecord.length - 1].level;
    } else {
        const passedAny = tierSummaries.filter(t => t.passCount > 0);
        if (passedAny.length > 0) {
            defaultLevel = passedAny[passedAny.length - 1].level;
        } else {
            const unlockedAny = tierSummaries.filter(t => t.anyUnlocked);
            if (unlockedAny.length > 0) {
                defaultLevel = unlockedAny[unlockedAny.length - 1].level;
            }
        }
    }

    return {
        levels,
        keyLevels,
        tierSummaries,
        passedStages,
        totalStages,
        defaultLevel,
    };
}

function resolveActiveLadderLevel(group, requestedLevel) {
    const meta = getStageLadderMeta(group);
    const parsed = Number(requestedLevel);
    if (Number.isInteger(parsed) && meta.levels.includes(parsed)) {
        return { activeLevel: parsed, meta };
    }
    return { activeLevel: meta.defaultLevel, meta };
}

function formatActivityDateRange(startTs, endTs) {
    const s = Number(startTs);
    const e = Number(endTs);
    if (!s || !e || Number.isNaN(s) || Number.isNaN(e)) return '';
    const fmt = (ts) => {
        const d = new Date(ts * 1000);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}/${m}/${day}`;
    };
    return `${fmt(s)}-${fmt(e)}`;
}

async function drawLineupChars(ctx, lang, chars, startX, rowCenterY) {
    const cardSize = 44;
    const gap = 7;
    const list = chars.slice(0, 4);

    for (let cIdx = 0; cIdx < list.length; cIdx++) {
        const char = list[cIdx];
        const cardX = startX + cIdx * (cardSize + gap);
        const cardY = rowCenterY - cardSize / 2;

        ctx.save();
        ctx.fillStyle = '#151820';
        drawRoundedRect(ctx, cardX, cardY, cardSize, cardSize, 4, true, false);
        ctx.clip();

        const avatarImg = await loadCachedImage(char.avatarUrl);
        if (avatarImg) {
            ctx.drawImage(avatarImg, cardX, cardY, cardSize, cardSize);
        } else {
            drawText(ctx, lang, '?', cardX + cardSize / 2, cardY + cardSize / 2, 14, '#FFFFFF', 'center', 'bold');
        }
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.lineWidth = 1;
        drawRoundedRect(ctx, cardX, cardY, cardSize, cardSize, 4, false, true);
        ctx.restore();

        const rarityVal = char.rarity?.value || char.rarity?.key?.replace('rarity_', '') || '4';
        const rarityColor = RARITY_COLORS[rarityVal] || '#B0B0B5';
        ctx.fillStyle = rarityColor;
        ctx.fillRect(cardX + 1, cardY + cardSize - 3, cardSize - 2, 2.5);

        if (char.property && char.property.key) {
            await drawPropertyIcon(ctx, cardX + 2, cardY + 2, 11, char.property.key);
        }

        if (char.level != null) {
            ctx.fillStyle = 'rgba(11, 13, 18, 0.82)';
            ctx.fillRect(cardX + 1, cardY + cardSize - 13.5, 17, 10);
            ctx.fillStyle = '#F3F5F8';
            ctx.font = 'bold 8px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(char.level.toString(), cardX + 9.5, cardY + cardSize - 8.5);
        }

        if (char.potentialLevel != null) {
            const potentialVal = Number.parseInt(char.potentialLevel, 10);
            const potImg = await getPotentialImage(potentialVal);
            if (potImg) {
                ctx.drawImage(potImg, cardX + cardSize - 12, cardY + cardSize - 15, 10, 10);
            }
        }
    }
}

function drawFittedText(ctx, lang, text, x, y, maxWidth, size, color, align = 'left', weight = 'bold') {
    const family = getFontFamily(lang);
    ctx.save();
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    let fontSize = size;
    ctx.font = `${weight} ${fontSize}px "${family}"`;
    while (fontSize > 10 && ctx.measureText(text).width > maxWidth) {
        fontSize -= 1;
        ctx.font = `${weight} ${fontSize}px "${family}"`;
    }
    let output = text;
    if (ctx.measureText(output).width > maxWidth) {
        while (output.length > 1 && ctx.measureText(`${output}...`).width > maxWidth) {
            output = output.slice(0, -1);
        }
        output = `${output}...`;
    }
    ctx.fillText(output, x, y);
    ctx.restore();
}

function clampIndex(index, length) {
    if (length <= 0) return 0;
    if (index < 0) return 0;
    if (index >= length) return length - 1;
    return index;
}

// 格式化通關秒數為分秒 (mm:ss)
function formatPassTime(secs) {
    if (secs == null || isNaN(secs)) return '-';
    const m = Math.floor(secs / 60).toString().padStart(2, '0');
    const s = (secs % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

// 格式化 Unix 時間戳為日期時間
function formatTimestamp(ts) {
    if (!ts) return '-';
    const date = new Date(ts * 1000);
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    return `${y}/${m}/${d} ${hh}:${mm}`;
}

// 動態建構選單與按鈕組件
function buildMonumentComponents(groups, currentIndex, difficulty, lang, activeLevel = null) {
    const disableSwitch = groups.length <= 1;
    const maxOptions = 25;
    let startIdx = 0;
    if (groups.length > maxOptions && currentIndex >= maxOptions) {
        startIdx = Math.min(groups.length - maxOptions, Math.max(0, currentIndex - Math.floor(maxOptions / 2)));
    }
    const windowedGroups = groups.slice(startIdx, startIdx + maxOptions);
    const progressFmt = t(lang, 'monument_series_progress');

    const options = windowedGroups.map((g, offset) => {
        const index = startIdx + offset;
        const stats = computeGroupStats(g);
        const desc = typeof progressFmt === 'function'
            ? progressFmt(stats.totalPass, stats.totalCount)
            : `${stats.totalPass}/${stats.totalCount}`;
        return {
            label: (g?.name || `Series ${index + 1}`).substring(0, 100),
            description: desc.substring(0, 100),
            value: `${index}`,
            default: index === currentIndex,
        };
    });

    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId('monument:selectGroup')
        .setPlaceholder(getText(lang, 'monument_no_data_title', '影拓豐碑'))
        .setDisabled(disableSwitch)
        .addOptions(options);

    const isFirstPage = currentIndex === 0;
    const isLastPage = currentIndex === groups.length - 1;

    const prevGroupName = !isFirstPage && groups[currentIndex - 1]?.name 
        ? groups[currentIndex - 1].name 
        : getText(lang, 'btn_prev', '上一頁');
        
    const nextGroupName = !isLastPage && groups[currentIndex + 1]?.name 
        ? groups[currentIndex + 1].name 
        : getText(lang, 'btn_next', '下一頁');

    const currentGroup = groups[currentIndex];
    if (isStageLadderGroup(currentGroup)) {
        const { activeLevel: resolvedLevel, meta } = resolveActiveLadderLevel(currentGroup, activeLevel);
        const tierLabelFn = t(lang, 'monument_tier_label');
        const clearedFn = t(lang, 'monument_boss_cleared');
        const keyTag = getText(lang, 'monument_key_tier', '關鍵紀錄');

        const levelOptions = meta.tierSummaries.slice(0, maxOptions).map(tier => {
            const baseLabel = typeof tierLabelFn === 'function' ? tierLabelFn(tier.roman) : `Tier ${tier.roman}`;
            const label = tier.isKeyLevel ? `${baseLabel} (${keyTag})` : baseLabel;
            const clearedText = typeof clearedFn === 'function'
                ? clearedFn(tier.passCount, tier.totalCount)
                : `${tier.passCount}/${tier.totalCount}`;
            const timeSuffix = tier.bestTimes.length > 0 ? ` · ${tier.bestTimes.join(' / ')}` : '';
            return {
                label: label.substring(0, 100),
                description: `${clearedText}${timeSuffix}`.substring(0, 100),
                value: `${tier.level}`,
                default: tier.level === resolvedLevel,
            };
        });

        const rows = [new ActionRowBuilder().addComponents(selectMenu)];
        if (levelOptions.length > 0) {
            const levelSelect = new StringSelectMenuBuilder()
                .setCustomId('monument:selectLevel')
                .setPlaceholder(getText(lang, 'monument_select_tier_placeholder', '選擇挑戰難度 (I ~ VIII)'))
                .setDisabled(levelOptions.length <= 1)
                .addOptions(levelOptions);
            rows.push(new ActionRowBuilder().addComponents(levelSelect));
        }

        const levelIdx = meta.levels.indexOf(resolvedLevel);
        const isFirstLevel = levelIdx <= 0;
        const isLastLevel = levelIdx === -1 || levelIdx >= meta.levels.length - 1;

        const navButtons = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('monument:prevGroup')
                .setStyle(ButtonStyle.Secondary)
                .setEmoji('⬅️')
                .setLabel(prevGroupName.substring(0, 80))
                .setDisabled(isFirstPage),
            new ButtonBuilder()
                .setCustomId('monument:prevLevel')
                .setStyle(ButtonStyle.Primary)
                .setLabel(`◀ ${getText(lang, 'monument_prev_tier_btn', '上一難度')}`.substring(0, 80))
                .setDisabled(isFirstLevel),
            new ButtonBuilder()
                .setCustomId('monument:nextLevel')
                .setStyle(ButtonStyle.Primary)
                .setLabel(`${getText(lang, 'monument_next_tier_btn', '下一難度')} ▶`.substring(0, 80))
                .setDisabled(isLastLevel),
            new ButtonBuilder()
                .setCustomId('monument:nextGroup')
                .setStyle(ButtonStyle.Secondary)
                .setEmoji('➡️')
                .setLabel(nextGroupName.substring(0, 80))
                .setDisabled(isLastPage)
        );
        rows.push(navButtons);
        return rows;
    }

    const switchButtons = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('monument:prevGroup')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('⬅️')
            .setLabel(prevGroupName.substring(0, 80)) 
            .setDisabled(isFirstPage),
            
        new ButtonBuilder()
            .setCustomId('monument:toggleDifficulty')
            .setStyle(ButtonStyle.Primary)
            .setEmoji('⚔️')
            .setLabel(difficulty === 'hard' 
                ? getText(lang, 'monument_normal_btn', '切換至普通難度') 
                : getText(lang, 'monument_agony_btn', '切換至苦難難度')),

        new ButtonBuilder()
            .setCustomId('monument:nextGroup')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('➡️')
            .setLabel(nextGroupName.substring(0, 80))
            .setDisabled(isLastPage)
    );

    return [
        new ActionRowBuilder().addComponents(selectMenu),
        switchButtons,
    ];
}

// 建立回傳給 Discord 的 Embed 和 Attachment 負載
async function buildMonumentPayload(indieHard, index, difficulty, lang, ladderLevel = null) {
    const groups = indieHard.indieHardGroups || [];
    const currentIndex = clampIndex(index, groups.length);
    const targetGroup = groups[currentIndex];
    const isLadder = isStageLadderGroup(targetGroup);
    const activeLevel = isLadder ? resolveActiveLadderLevel(targetGroup, ladderLevel).activeLevel : null;
    
    // 預先並行加載當前畫布需要的所有網路圖片
    const urlsToLoad = new Set();
    if (targetGroup?.pic) urlsToLoad.add(targetGroup.pic);
    
    // 載入實體蝕刻章圖片 (initIcon / platedIcon)
    const achieve = targetGroup?.achieve;
    if (achieve && achieve.achievementData) {
        const iconUrl = achieve.isPlated ? achieve.achievementData.platedIcon : achieve.achievementData.initIcon;
        if (iconUrl) urlsToLoad.add(iconUrl);
    }
    
    const dungeons = targetGroup?.dungeonGroups || [];
    const collectCharsUrls = (record) => {
        if (record && Array.isArray(record.chars)) {
            record.chars.forEach(c => {
                if (c.avatarUrl) urlsToLoad.add(c.avatarUrl);
                if (c.property && c.property.key) {
                    const iconUrl = ELEMENT_ICONS[c.property.key];
                    if (iconUrl) urlsToLoad.add(iconUrl);
                }
            });
        }
    };

    dungeons.forEach(d => {
        if (isLadder) {
            const matched = (d.dungeons || []).find(item => Number(item?.difficultyLevel) === activeLevel);
            collectCharsUrls(matched?.bestRecord);
        } else {
            const record = difficulty === 'hard' ? d.hardDungeon?.bestRecord : d.normalDungeon?.bestRecord;
            collectCharsUrls(record);
        }
    });

    // 並行載入所有圖片至快取
    await Promise.all(Array.from(urlsToLoad).map(url => loadCachedImage(url)));

    const card = await generateMonumentImage(indieHard, currentIndex, difficulty, lang, { ladderLevel: activeLevel });

    const fileName = 'endfield_monument.png';
    const attachment = new AttachmentBuilder(card.buffer, { name: fileName });
    
    let modeSuffix = '';
    if (isLadder) {
        const tierLabelFn = t(lang, 'monument_tier_label');
        const roman = toRomanNumeral(activeLevel);
        modeSuffix = ` [${typeof tierLabelFn === 'function' ? tierLabelFn(roman) : roman}]`;
    } else if (difficulty === 'hard') {
        modeSuffix = ` [${getText(lang, 'monument_agony', '苦難')}]`;
    }
        
    const embed = new EmbedBuilder()
        .setColor(0xF4D216)
        .setTitle(typeof t(lang, 'monument_title') === 'function' 
            ? t(lang, 'monument_title')(`${card.groupName}${modeSuffix}`) 
            : `${card.groupName}${modeSuffix} 進度`)
        .setImage(`attachment://${fileName}`)
        .setFooter({ text: t(lang, 'bot_name') })
        .setTimestamp();

    return {
        currentIndex,
        activeLevel,
        embed,
        attachment,
        components: buildMonumentComponents(groups, currentIndex, difficulty, lang, activeLevel),
    };
}

function setMonumentState(messageId, state) {
    while (monumentViewState.size >= MAX_CACHED_MONUMENT_VIEWS) {
        const oldestKey = monumentViewState.keys().next().value;
        if (!oldestKey) break;
        clearMonumentState(oldestKey);
    }

    const existing = monumentViewState.get(messageId);
    if (existing?.timeoutId) clearTimeout(existing.timeoutId);
    if (existing?.controlsTimeoutId) clearTimeout(existing.controlsTimeoutId);

    const timeoutId = setTimeout(() => {
        monumentViewState.delete(messageId);
    }, MONUMENT_VIEW_TTL_MS);
    
    if (typeof timeoutId.unref === 'function') timeoutId.unref();
    
    monumentViewState.set(messageId, { ...state, timeoutId, expiresAt: Date.now() + MONUMENT_VIEW_TTL_MS });
}

function clearMonumentState(messageId) {
    const existing = monumentViewState.get(messageId);
    if (!existing) return;
    if (existing.timeoutId) clearTimeout(existing.timeoutId);
    if (existing.controlsTimeoutId) clearTimeout(existing.controlsTimeoutId);
    monumentViewState.delete(messageId);
}

function refreshControlsTimer(message) {
    const state = monumentViewState.get(message.id);
    if (!state) return;

    if (state.controlsTimeoutId) {
        clearTimeout(state.controlsTimeoutId);
    }

    const newTimeoutId = setTimeout(async () => {
        try {
            await message.edit({ components: [] });
            clearMonumentState(message.id);
        } catch (removeError) {
            console.warn('[monument] 移除過期按鈕失敗', removeError?.message || removeError);
        }
    }, MONUMENT_COMPONENT_LIFETIME_MS);

    if (typeof newTimeoutId.unref === 'function') newTimeoutId.unref();

    state.controlsTimeoutId = newTimeoutId;
}

function resolveInteractionLang(interaction, stateLang) {
    if (stateLang) return stateLang;
    const locale = interaction?.locale || '';
    if (locale.startsWith('ja')) return 'ja';
    if (locale.startsWith('zh-CN')) return 'zh_Hans';
    if (locale.startsWith('zh-TW') || locale.startsWith('zh-HK')) return 'zh_Hant';
    return 'en';
}

function getMonumentInteractionText(lang, key) {
    const fallbackByKey = {
        monument_panel_expired: 'This panel has expired. Please run /monument again.',
        monument_panel_owner_only: 'Only the command user can switch this panel.',
        monument_panel_invalid_option: 'Invalid series option.',
    };
    return getText(lang, key, fallbackByKey[key] || 'Unknown error.');
}

function drawColumnHeaders(ctx, lang, tableX, headerY, tableW, headerH, colX) {
    ctx.save();
    ctx.fillStyle = colors.headerBg;
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, tableX, headerY, tableW, headerH, 3, true, true);

    const headers = [
        getText(lang, 'monument_best_record', '最佳通關紀錄'),
        getText(lang, 'monument_pass_time', '通關時間'),
        getText(lang, 'monument_lineup', '通關陣容'),
        getText(lang, 'monument_status', '狀態')
    ];
    const centerY = headerY + headerH / 2;
    drawText(ctx, lang, headers[0], colX[0], centerY, 12, colors.textSub, 'left', 'bold');
    drawText(ctx, lang, headers[1], colX[1], centerY, 12, colors.textSub, 'center', 'bold');
    drawText(ctx, lang, headers[2], colX[2], centerY, 12, colors.textSub, 'left', 'bold');
    drawText(ctx, lang, headers[3], colX[3], centerY, 12, colors.textSub, 'center', 'bold');
    ctx.restore();
}

async function drawStageRow(ctx, lang, {
    rowX,
    rowY,
    rowW,
    rowH,
    colX,
    displayName,
    subText,
    subIsLevel = false,
    isPass,
    isLocked = false,
    record = null,
    noRecordText = null,
}) {
    const rowCenterY = rowY + rowH / 2;

    ctx.save();
    ctx.fillStyle = isPass ? colors.panelBg : colors.panelBgDim;
    ctx.strokeStyle = isPass ? colors.border : colors.borderDim;
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, rowX, rowY, rowW, rowH, 4, true, true);

    // 左側圖二風格狀態細條與菱形徽記
    ctx.fillStyle = isPass ? colors.yellow : (isLocked ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.18)');
    ctx.fillRect(rowX + 1, rowY + 1, 3.5, rowH - 2);

    // 淡色三角形戰術暗紋
    drawTriangleMark(ctx, rowX + rowW - 36, rowCenterY, 15, null, 'rgba(255, 255, 255, 0.045)', 1.5);
    ctx.restore();

    drawDiamondMark(ctx, rowX + 16, rowCenterY - 11, 3.5, isPass ? colors.yellow : 'rgba(255, 255, 255, 0.25)');
    drawFittedText(
        ctx,
        lang,
        displayName || '-',
        colX[0],
        rowCenterY - 11,
        180,
        14,
        isPass ? colors.textMain : '#B8BECB',
        'left',
        'bold'
    );

    if (subIsLevel && subText) {
        drawText(ctx, lang, subText, colX[0], rowCenterY + 12, 11, colors.red, 'left', 'bold');
    } else {
        drawText(ctx, lang, subText || '-', colX[0], rowCenterY + 12, 11, subText ? colors.textSub : colors.textLight, 'left', 'normal');
    }

    if (isPass && record?.passTs != null) {
        const timeStr = formatPassTime(record.passTs);
        drawClockIcon(ctx, colX[1] - 21, rowCenterY, 5.5, colors.yellow);
        drawText(ctx, lang, timeStr, colX[1] + 9, rowCenterY, 13, colors.textMain, 'center', 'bold');
    } else {
        drawText(ctx, lang, '--:--', colX[1], rowCenterY, 13, colors.textLight, 'center', 'bold');
    }

    if (isPass && record && Array.isArray(record.chars) && record.chars.length > 0) {
        await drawLineupChars(ctx, lang, record.chars, colX[2], rowCenterY);
    } else if (isPass && !record && noRecordText) {
        drawFittedText(ctx, lang, noRecordText, colX[2], rowCenterY, 195, 11, colors.textSub, 'left', 'normal');
    } else {
        drawText(ctx, lang, '-', colX[2], rowCenterY, 13, colors.textLight);
    }

    drawPassBadge(ctx, lang, isPass, colX[3], rowCenterY, isLocked);
}

async function renderDefaultTablePanel(ctx, targetGroup, difficulty, lang, tableX, tableY, tableW) {
    const headerH = 34;
    const headerGap = 10;
    const rowGap = 8;
    const colX = [tableX + 28, tableX + 245, tableX + 312, tableX + 584];

    drawColumnHeaders(ctx, lang, tableX, tableY, tableW, headerH, colX);

    const dungeons = targetGroup?.dungeonGroups || [];
    const rowCount = Math.max(1, dungeons.length);
    const rowH = rowCount <= 3 ? 112 : (rowCount <= 4 ? 92 : (rowCount <= 6 ? 72 : 68));
    const bodyTop = tableY + headerH + headerGap;

    for (let index = 0; index < rowCount; index++) {
        const dungeon = dungeons[index];
        const rowY = bodyTop + index * (rowH + rowGap);
        const currentDungeon = dungeon ? (difficulty === 'hard' ? dungeon.hardDungeon : dungeon.normalDungeon) : null;

        if (currentDungeon) {
            const isPass = currentDungeon.isPass || false;
            const isLocked = currentDungeon.isUnlocked === false;
            const record = currentDungeon.bestRecord;
            const displayName = (currentDungeon.name || '').replace(/·苦難$/, '').replace(/·Agony$/, '');
            let subText = '-';
            let subIsLevel = false;
            if (isPass && record?.ts) {
                subText = formatTimestamp(record.ts);
            } else if (currentDungeon.recommendLevel != null) {
                const recFn = t(lang, 'monument_recommend_lv');
                subText = typeof recFn === 'function' ? recFn(currentDungeon.recommendLevel) : `Lv.${currentDungeon.recommendLevel}`;
                subIsLevel = true;
            }

            await drawStageRow(ctx, lang, {
                rowX: tableX,
                rowY,
                rowW: tableW,
                rowH,
                colX,
                displayName,
                subText,
                subIsLevel,
                isPass,
                isLocked,
                record,
            });
        } else {
            await drawStageRow(ctx, lang, {
                rowX: tableX,
                rowY,
                rowW: tableW,
                rowH,
                colX,
                displayName: '-',
                subText: '-',
                isPass: false,
                isLocked: false,
                record: null,
            });
        }
    }
}

function shortenBossName(name) {
    if (!name) return '-';
    return String(name).replace(/^[^·]+·/, '').trim() || String(name);
}

function formatShortDate(ts) {
    if (!ts) return '-';
    const d = new Date(Number(ts) * 1000);
    if (Number.isNaN(d.getTime())) return '-';
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${m}/${day} ${hh}:${mm}`;
}

async function renderStageLadderPanel(ctx, targetGroup, activeLevel, meta, lang, tableX, tableY, tableW, tableH) {
    // Block 1: 頂部階梯進度條與 I~VIII 難度方塊
    const stripBoxH = 68;
    ctx.save();
    ctx.fillStyle = colors.panelBg;
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, tableX, tableY, tableW, stripBoxH, 4, true, true);

    const ratio = meta.totalStages > 0 ? Math.max(0, Math.min(1, meta.passedStages / meta.totalStages)) : 0;
    ctx.fillStyle = colors.progressBg;
    ctx.fillRect(tableX + 1, tableY + 1, tableW - 2, 3);
    if (ratio > 0) {
        ctx.fillStyle = colors.yellow;
        ctx.fillRect(tableX + 1, tableY + 1, Math.round((tableW - 2) * ratio), 3);
    }
    ctx.restore();

    drawFittedText(ctx, lang, getText(lang, 'monument_tier_progress', '階段通關進度'), tableX + 16, tableY + 25, 84, 10, colors.textSub, 'left', 'bold');
    drawText(ctx, lang, `${meta.passedStages} / ${meta.totalStages}`, tableX + 16, tableY + 46, 15, colors.textMain, 'left', '900');

    const tiers = meta.tierSummaries;
    if (tiers.length > 0) {
        const stripX = tableX + 108;
        const stripY = tableY + 14;
        const stripW = tableW - 122;
        const gap = 6;
        const badgeW = Math.min(64, Math.floor((stripW - gap * (tiers.length - 1)) / tiers.length));
        const totalStripW = tiers.length * badgeW + (tiers.length - 1) * gap;
        const startX = stripX + Math.max(0, stripW - totalStripW);
        const badgeH = 42;

        tiers.forEach((tier, idx) => {
            const bx = startX + idx * (badgeW + gap);
            const isSelected = tier.level === activeLevel;
            const allPass = tier.totalCount > 0 && tier.passCount === tier.totalCount;
            const partialPass = tier.passCount > 0 && tier.passCount < tier.totalCount;

            let fill = 'rgba(255, 255, 255, 0.03)';
            let stroke = 'rgba(255, 255, 255, 0.08)';
            let romanColor = '#6B7280';
            let subColor = '#5E6573';
            let accentColor = null;

            if (isSelected) {
                fill = '#F3F5F8';
                stroke = '#FFFFFF';
                romanColor = '#11131A';
                subColor = allPass ? '#15803D' : '#374151';
                accentColor = colors.yellow;
            } else if (allPass) {
                fill = 'rgba(255, 255, 255, 0.10)';
                stroke = 'rgba(255, 255, 255, 0.24)';
                romanColor = '#F3F5F8';
                subColor = colors.green;
                accentColor = tier.isKeyLevel ? colors.yellow : 'rgba(255, 255, 255, 0.35)';
            } else if (partialPass) {
                fill = 'rgba(255, 255, 255, 0.07)';
                stroke = 'rgba(244, 210, 22, 0.35)';
                romanColor = '#F3F5F8';
                subColor = '#FBBF24';
                accentColor = colors.yellow;
            }

            ctx.save();
            ctx.fillStyle = fill;
            ctx.strokeStyle = stroke;
            ctx.lineWidth = 1;
            drawRoundedRect(ctx, bx, stripY, badgeW, badgeH, 3, true, true);

            if (accentColor) {
                ctx.fillStyle = accentColor;
                ctx.fillRect(bx + 1, stripY + badgeH - 3, badgeW - 2, 2.5);
            }

            if (tier.isKeyLevel) {
                drawDiamondMark(ctx, bx + badgeW - 8, stripY + 8, 2.5, isSelected ? colors.crimson : colors.yellow);
            }

            drawText(ctx, lang, tier.roman, bx + badgeW / 2, stripY + 15, 13, romanColor, 'center', '900');
            const subLabel = `${tier.passCount}/${tier.totalCount}`;
            if (allPass) {
                drawCheckIcon(ctx, bx + badgeW / 2 - 13, stripY + 31, 6.5, subColor, 1.6);
                drawText(ctx, lang, subLabel, bx + badgeW / 2 + 4, stripY + 31, 9, subColor, 'center', 'bold');
            } else {
                drawText(ctx, lang, subLabel, bx + badgeW / 2, stripY + 31, 9, subColor, 'center', 'bold');
            }
            ctx.restore();
        });
    }

    // Block 2: 選定難度 Boss 關卡明細列
    const selectedTier = meta.tierSummaries.find(t => t.level === activeLevel);
    const entries = selectedTier ? selectedTier.entries : (targetGroup?.dungeonGroups || []).map(dg => ({ dungeonGroup: dg, dungeon: null }));
    const rowCount = Math.max(entries.length, 2);
    const detailY = tableY + stripBoxH + 12;
    const detailHeaderH = 34;
    const detailRowGap = 8;
    const detailRowH = rowCount <= 2 ? 78 : 72;
    const colX = [tableX + 28, tableX + 245, tableX + 312, tableX + 584];

    drawColumnHeaders(ctx, lang, tableX, detailY, tableW, detailHeaderH, colX);

    const bodyTop = detailY + detailHeaderH + 8;
    const roman = toRomanNumeral(activeLevel);

    for (let index = 0; index < entries.length; index++) {
        const { dungeonGroup: dg, dungeon: dun } = entries[index];
        const rowY = bodyTop + index * (detailRowH + detailRowGap);
        const isPass = dun?.isPass || false;
        const isLocked = dun ? dun.isUnlocked === false : false;
        const record = dun?.bestRecord;
        const displayName = dun?.name || `${dg?.name || '-'}${roman}`;

        let subText = '-';
        let subIsLevel = false;
        if (isPass && record?.ts) {
            subText = formatTimestamp(record.ts);
        } else if (dun?.recommendLevel != null) {
            const recFn = t(lang, 'monument_recommend_lv');
            subText = typeof recFn === 'function' ? recFn(dun.recommendLevel) : `Lv.${dun.recommendLevel}`;
            subIsLevel = true;
        }

        await drawStageRow(ctx, lang, {
            rowX: tableX,
            rowY,
            rowW: tableW,
            rowH: detailRowH,
            colX,
            displayName,
            subText,
            subIsLevel,
            isPass,
            isLocked,
            record,
            noRecordText: getText(lang, 'monument_no_tier_record', '非關鍵難度無陣容紀錄'),
        });
    }

    const detailTotalH = detailHeaderH + 8 + rowCount * detailRowH + (rowCount - 1) * detailRowGap;

    // Block 3: 底部關鍵難度 (III / V / VIII) 紀錄總覽
    const keyTiers = meta.tierSummaries.filter(tier => tier.isKeyLevel);
    if (keyTiers.length > 0) {
        const keyPanelY = detailY + detailTotalH + 12;
        const keyPanelH = Math.max(166, (tableY + tableH) - keyPanelY);
        const keyHeaderH = 34;

        ctx.save();
        ctx.fillStyle = colors.panelBg;
        ctx.strokeStyle = colors.border;
        ctx.lineWidth = 1;
        drawRoundedRect(ctx, tableX, keyPanelY, tableW, keyPanelH, 4, true, true);

        ctx.fillStyle = colors.headerBg;
        ctx.fillRect(tableX + 1, keyPanelY + 1, tableW - 2, keyHeaderH - 1);
        ctx.beginPath();
        ctx.moveTo(tableX, keyPanelY + keyHeaderH);
        ctx.lineTo(tableX + tableW, keyPanelY + keyHeaderH);
        ctx.strokeStyle = colors.border;
        ctx.stroke();
        ctx.restore();

        drawDiamondMark(ctx, tableX + 16, keyPanelY + 17, 3.5, colors.yellow);
        drawText(ctx, lang, getText(lang, 'monument_key_summary_title', '關鍵難度紀錄總覽'), tableX + 26, keyPanelY + 17, 12, colors.textMain, 'left', 'bold');
        drawText(ctx, lang, keyTiers.map(kt => kt.roman).join(' / '), tableX + tableW - 18, keyPanelY + 17, 11, colors.textSub, 'right', 'bold');

        const cardsPadX = 14;
        const cardsPadY = 10;
        const cardGap = 10;
        const cardsAreaW = tableW - cardsPadX * 2;
        const cardW = Math.floor((cardsAreaW - cardGap * (keyTiers.length - 1)) / keyTiers.length);
        const cardH = keyPanelH - keyHeaderH - cardsPadY * 2;
        const cardY = keyPanelY + keyHeaderH + cardsPadY;
        const tierLabelFn = t(lang, 'monument_tier_label');

        keyTiers.forEach((kt, kIdx) => {
            const cx = tableX + cardsPadX + kIdx * (cardW + cardGap);
            const isCurrent = kt.level === activeLevel;
            const allPass = kt.totalCount > 0 && kt.passCount === kt.totalCount;

            ctx.save();
            ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
            ctx.strokeStyle = isCurrent ? 'rgba(244, 210, 22, 0.7)' : colors.border;
            ctx.lineWidth = isCurrent ? 1.5 : 1;
            drawRoundedRect(ctx, cx, cardY, cardW, cardH, 4, true, true);

            const subHeadH = 26;
            ctx.save();
            ctx.beginPath();
            ctx.rect(cx + 1, cardY + 1, cardW - 2, subHeadH);
            ctx.clip();
            ctx.fillStyle = isCurrent ? '#F3F5F8' : 'rgba(255, 255, 255, 0.08)';
            ctx.fillRect(cx + 1, cardY + 1, cardW - 2, subHeadH);
            ctx.restore();

            if (isCurrent) {
                ctx.fillStyle = colors.yellow;
                ctx.fillRect(cx + 1, cardY + 1, 4, subHeadH);
            }

            const titleText = typeof tierLabelFn === 'function' ? tierLabelFn(kt.roman) : `Tier ${kt.roman}`;
            drawText(ctx, lang, titleText, cx + 11, cardY + subHeadH / 2 + 1, 11, isCurrent ? '#11131A' : colors.textMain, 'left', '900');
            drawText(
                ctx,
                lang,
                `${kt.passCount}/${kt.totalCount}`,
                cx + cardW - 10,
                cardY + subHeadH / 2 + 1,
                10,
                allPass ? (isCurrent ? '#15803D' : colors.green) : (isCurrent ? '#4B5563' : colors.textSub),
                'right',
                'bold'
            );

            const bossBodyY = cardY + subHeadH + 4;
            const bossSlotH = Math.floor((cardH - subHeadH - 8) / Math.max(kt.entries.length, 1));
            kt.entries.forEach((entry, bIdx) => {
                const by = bossBodyY + bIdx * bossSlotH;
                const dun = entry.dungeon;
                const isPass = dun?.isPass || false;
                const isLocked = dun ? dun.isUnlocked === false : false;
                const rec = dun?.bestRecord;
                const bossShort = shortenBossName(entry.dungeonGroup?.name || dun?.name);

                ctx.fillStyle = isPass ? colors.yellow : 'rgba(255, 255, 255, 0.16)';
                ctx.fillRect(cx + 8, by + 7, 3, bossSlotH - 14);

                drawFittedText(ctx, lang, bossShort, cx + 16, by + 13, cardW - 72, 11, colors.textMain, 'left', 'bold');
                const timeStr = isPass && rec?.passTs != null ? formatPassTime(rec.passTs) : '--:--';
                drawText(ctx, lang, timeStr, cx + cardW - 10, by + 13, 12, isPass ? colors.textMain : colors.textLight, 'right', '900');

                const subLeft = isPass && rec?.ts ? formatShortDate(rec.ts) : '-';
                const subRight = isPass
                    ? getText(lang, 'img_monument_pass', '已通關')
                    : (isLocked ? getText(lang, 'monument_locked', '未解鎖') : getText(lang, 'img_monument_not_pass', '未通關'));
                drawText(ctx, lang, subLeft, cx + 16, by + 29, 9, colors.textSub, 'left', 'normal');
                drawText(ctx, lang, subRight, cx + cardW - 10, by + 29, 9, isPass ? colors.green : colors.textLight, 'right', 'bold');

                if (bIdx < kt.entries.length - 1) {
                    ctx.beginPath();
                    ctx.moveTo(cx + 8, by + bossSlotH);
                    ctx.lineTo(cx + cardW - 8, by + bossSlotH);
                    ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
                    ctx.lineWidth = 1;
                    ctx.stroke();
                }
            });

            ctx.restore();
        });
    }
}

// 主繪圖邏輯：繪製影拓豐碑資訊圖卡 (含陣容與時間資訊)
async function generateMonumentImage(indieHard, selectedIndex, difficulty, lang, options = {}) {
    const groups = indieHard.indieHardGroups || [];
    const targetGroup = groups[selectedIndex];
    const groupName = targetGroup?.name || '-';
    const isLadder = isStageLadderGroup(targetGroup);
    const ladderInfo = isLadder ? resolveActiveLadderLevel(targetGroup, options.ladderLevel) : null;

    const tableX = 356;
    const tableY = 122;
    const tableW = 648;
    let tableH = 466;
    if (isLadder) {
        const bossCount = Math.max(targetGroup?.dungeonGroups?.length || 0, 2);
        const detailRowH = bossCount <= 2 ? 78 : 72;
        const detailH = 34 + 8 + bossCount * detailRowH + (bossCount - 1) * 8;
        const hasKey = ladderInfo.meta.tierSummaries.some(t => t.isKeyLevel);
        const keyPanelH = hasKey ? Math.max(166, 34 + 20 + bossCount * 44 + 20) : 0;
        tableH = bossCount <= 2
            ? (hasKey ? 466 : 68 + 12 + detailH)
            : (68 + 12 + detailH + (hasKey ? 12 + keyPanelH : 0));
    } else {
        const rowCount = Math.max(1, targetGroup?.dungeonGroups?.length || 0);
        const rowH = rowCount <= 3 ? 112 : (rowCount <= 4 ? 92 : (rowCount <= 6 ? 72 : 68));
        tableH = 34 + 10 + rowCount * rowH + (rowCount - 1) * 8;
    }

    const width = 1040;
    const height = Math.max(630, tableY + tableH + 46);
    const scale = 2; // 雙倍 Retina 高清渲染
    const canvas = createCanvas(width * scale, height * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);

    // 1. 計算總通關與當前系列數據
    const { totalPass, totalCount, isAllCleared } = computeTotalMonumentStats(groups);
    const seriesStats = computeGroupStats(targetGroup);

    const updatedAt = new Date();
    const updateTime = updatedAt.toLocaleString(lang === 'ja' ? 'ja-JP' : lang === 'en' ? 'en-US' : 'zh-TW', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    });

    const bannerImg = targetGroup?.pic ? await loadCachedImage(targetGroup.pic) : null;

    // 2. 圖一風格：深灰煙霧底色 + 極微弱當前海報暗化氛圍 + 左側刻度尺
    const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
    bgGrad.addColorStop(0, colors.bgTop);
    bgGrad.addColorStop(0.52, colors.bgMid);
    bgGrad.addColorStop(1, colors.bgBottom);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    if (bannerImg) {
        ctx.save();
        ctx.globalAlpha = 0.085;
        drawImageCover(ctx, bannerImg, 0, 0, width, height);
        ctx.restore();
    }

    // 煙霧氛圍光暈與四角壓暗
    const smokeGlow = ctx.createRadialGradient(width * 0.45, height * 0.42, 40, width * 0.45, height * 0.42, width * 0.72);
    smokeGlow.addColorStop(0, 'rgba(215, 222, 236, 0.08)');
    smokeGlow.addColorStop(0.55, 'rgba(30, 33, 41, 0.25)');
    smokeGlow.addColorStop(1, 'rgba(10, 11, 15, 0.72)');
    ctx.fillStyle = smokeGlow;
    ctx.fillRect(0, 0, width, height);

    // 極細戰術網格紋理
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    for (let i = 40; i < height; i += 40) {
        ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(width, i); ctx.stroke();
    }
    for (let i = 40; i < width; i += 40) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, height); ctx.stroke();
    }

    drawLeftTelemetryTicks(ctx, height);

    // 3. 頂部遊戲標頭列 (`// 影拓豐碑總覽` + TOTAL CLEAR 計數)
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1.5;
    drawDiamondMark(ctx, 56, 36, 18, null, 'rgba(255, 255, 255, 0.08)', 1.5);
    ctx.restore();
    drawText(ctx, lang, `// ${getText(lang, 'img_monument_overview', '影拓豐碑總覽')}`, 44, 36, 13, 'rgba(232, 236, 244, 0.78)', 'left', 'bold');

    // 右上角總覽進度標籤
    const family = getFontFamily(lang);
    const totalValStr = `${totalPass}`;
    const totalDenStr = ` / ${totalCount}`;
    ctx.font = `900 15px "${family}"`;
    const valW = ctx.measureText(totalValStr).width;
    ctx.font = `bold 12px "${family}"`;
    const denW = ctx.measureText(totalDenStr).width;
    const totalLabel = getText(lang, 'img_monument_overview', '總覽');
    ctx.font = `bold 11px "${family}"`;
    const labelW = Math.min(220, Math.ceil(ctx.measureText(totalLabel).width));

    const pillW = Math.max(150, labelW + valW + denW + 42);
    const pillH = 28;
    const pillX = tableX + tableW - pillW;
    const pillY = 22;

    ctx.save();
    ctx.fillStyle = 'rgba(13, 15, 20, 0.82)';
    ctx.strokeStyle = isAllCleared ? 'rgba(244, 210, 22, 0.55)' : colors.border;
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 3, true, true);
    ctx.fillStyle = colors.yellow;
    ctx.fillRect(pillX + 1, pillY + 1, 3.5, pillH - 2);
    ctx.restore();

    drawFittedText(ctx, lang, totalLabel, pillX + 12, pillY + pillH / 2, labelW + 4, 11, colors.textSub, 'left', 'bold');
    drawText(ctx, lang, totalDenStr, pillX + pillW - 12, pillY + pillH / 2 + 1, 12, colors.textSub, 'right', 'bold');
    drawText(ctx, lang, totalValStr, pillX + pillW - 12 - denW, pillY + pillH / 2, 15, isAllCleared ? colors.yellow : colors.textMain, 'right', '900');

    // 4. 左側圖一風格海報與六角蝕刻章區塊
    const posterX = 44;
    const posterY = 76;
    const posterW = 276;
    const posterH = 345;

    if (bannerImg) {
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
        ctx.shadowBlur = 22;
        ctx.shadowOffsetY = 10;
        const imgRatio = bannerImg.width / bannerImg.height;
        const boxRatio = posterW / posterH;
        let dw = posterW;
        let dh = posterH;
        if (imgRatio > boxRatio) {
            dh = posterW / imgRatio;
        } else {
            dw = posterH * imgRatio;
        }
        const dx = posterX + (posterW - dw) / 2;
        const dy = posterY + (posterH - dh) / 2;
        ctx.drawImage(bannerImg, dx, dy, dw, dh);
        ctx.restore();
    } else {
        ctx.save();
        ctx.fillStyle = '#14171E';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.lineWidth = 1;
        drawRoundedRect(ctx, posterX, posterY, posterW, posterH, 2, true, true);
        drawText(ctx, lang, groupName, posterX + posterW / 2, posterY + posterH / 2, 16, colors.textSub, 'center', 'bold');
        ctx.restore();
    }

    // 海報下方：圖一風格系列進度條與 [✓] 標籤
    const barRowY = posterY + posterH + 18;
    drawDiamondMark(ctx, posterX + 8, barRowY, 5, null, 'rgba(235, 239, 247, 0.85)', 1.4);
    drawDiamondMark(ctx, posterX + 8, barRowY, 2, 'rgba(235, 239, 247, 0.85)');

    const trackX = posterX + 22;
    const trackW = posterW - 58;
    const trackH = 4;
    const seriesAllPass = seriesStats.totalCount > 0 && seriesStats.totalPass === seriesStats.totalCount;
    const seriesRatio = seriesStats.totalCount > 0 ? Math.max(0, Math.min(1, seriesStats.totalPass / seriesStats.totalCount)) : 0;

    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(trackX, barRowY - trackH / 2, trackW, trackH);
    if (seriesRatio > 0) {
        ctx.fillStyle = seriesAllPass ? colors.yellow : '#E5E7EB';
        ctx.fillRect(trackX, barRowY - trackH / 2, Math.round(trackW * seriesRatio), trackH);
    }

    const bracketRightX = posterX + posterW;
    if (seriesAllPass) {
        drawText(ctx, lang, '[', bracketRightX - 24, barRowY, 11, colors.textSub, 'center', 'bold');
        drawCheckIcon(ctx, bracketRightX - 13, barRowY, 7, colors.yellow, 1.8);
        drawText(ctx, lang, ']', bracketRightX - 3, barRowY, 11, colors.textSub, 'center', 'bold');
    } else {
        drawText(ctx, lang, `${seriesStats.totalPass}/${seriesStats.totalCount}`, bracketRightX, barRowY, 10, colors.textSub, 'right', 'bold');
    }

    // 系列名稱 + 蝕刻章狀態 + 右側六角形蝕刻章 (圖一比例)
    const metaTopY = barRowY + 26;
    const hexCx = posterX + posterW - 40;
    const hexCy = metaTopY + 28;
    const hexRadius = 38;

    drawFittedText(ctx, lang, groupName, posterX, metaTopY + 6, 178, 19, colors.textMain, 'left', '900');

    const achieve = targetGroup?.achieve;
    const isPlated = achieve?.isPlated || false;
    const iconUrl = achieve?.achievementData
        ? (isPlated ? achieve.achievementData.platedIcon : achieve.achievementData.initIcon)
        : null;
    const badgeImg = iconUrl ? await loadCachedImage(iconUrl) : null;

    // 鍍層狀態膠囊
    const statusText = (achieve && achieve.achievementData)
        ? (isPlated ? getText(lang, 'monument_plated', '蝕刻章已鍍層') : getText(lang, 'monument_not_plated', '蝕刻章未鍍層'))
        : (isAllCleared ? getText(lang, 'monument_plated', '蝕刻章已鍍層') : getText(lang, 'monument_not_plated', '蝕刻章未鍍層'));

    const statusY = metaTopY + 27;
    ctx.font = `bold 10px "${family}"`;
    const statusW = Math.min(186, Math.max(94, Math.ceil(ctx.measureText(statusText).width) + 30));
    const statusH = 20;
    ctx.save();
    ctx.fillStyle = isPlated ? 'rgba(244, 210, 22, 0.13)' : 'rgba(255, 255, 255, 0.06)';
    ctx.strokeStyle = isPlated ? 'rgba(244, 210, 22, 0.55)' : 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, posterX, statusY, statusW, statusH, 3, true, true);
    drawDiamondMark(ctx, posterX + 10, statusY + statusH / 2, 3, isPlated ? colors.yellow : colors.textLight);
    drawFittedText(ctx, lang, statusText, posterX + 18, statusY + statusH / 2, statusW - 24, 10, isPlated ? colors.yellow : colors.textSub, 'left', 'bold');
    ctx.restore();

    const progressFmt = t(lang, 'monument_series_progress');
    const seriesProgressStr = typeof progressFmt === 'function'
        ? progressFmt(seriesStats.totalPass, seriesStats.totalCount)
        : `${seriesStats.totalPass}/${seriesStats.totalCount}`;
    drawFittedText(ctx, lang, seriesProgressStr, posterX, statusY + 34, 178, 11, colors.textSub, 'left', 'bold');

    // 右側六角形光澤框與蝕刻章
    ctx.save();
    ctx.shadowColor = isPlated ? 'rgba(244, 210, 22, 0.22)' : 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 14;
    const outerHex = getHexagonPoints(hexCx, hexCy, hexRadius, true);
    const hexGrad = ctx.createLinearGradient(hexCx - hexRadius, hexCy - hexRadius, hexCx + hexRadius, hexCy + hexRadius);
    if (isPlated) {
        hexGrad.addColorStop(0, '#363C4A');
        hexGrad.addColorStop(0.5, '#252A36');
        hexGrad.addColorStop(1, '#1A1D26');
    } else {
        hexGrad.addColorStop(0, '#22252E');
        hexGrad.addColorStop(1, '#15171D');
    }
    drawPolygon(ctx, outerHex, hexGrad, isPlated ? 'rgba(235, 240, 248, 0.65)' : 'rgba(255, 255, 255, 0.2)', 1.5);
    ctx.restore();

    ctx.save();
    const innerHex = getHexagonPoints(hexCx, hexCy, hexRadius - 3, true);
    ctx.beginPath();
    ctx.moveTo(innerHex[0].x, innerHex[0].y);
    for (let i = 1; i < innerHex.length; i++) ctx.lineTo(innerHex[i].x, innerHex[i].y);
    ctx.closePath();
    ctx.clip();

    if (isPlated) {
        const holoGrad = ctx.createLinearGradient(hexCx - hexRadius, hexCy - hexRadius, hexCx + hexRadius, hexCy + hexRadius);
        holoGrad.addColorStop(0, 'rgba(130, 230, 255, 0.14)');
        holoGrad.addColorStop(0.5, 'rgba(244, 210, 22, 0.10)');
        holoGrad.addColorStop(1, 'rgba(200, 160, 255, 0.14)');
        ctx.fillStyle = holoGrad;
        ctx.fillRect(hexCx - hexRadius, hexCy - hexRadius, hexRadius * 2, hexRadius * 2);
    }

    if (badgeImg) {
        const imgSize = hexRadius * 1.48;
        ctx.drawImage(badgeImg, hexCx - imgSize / 2, hexCy - imgSize / 2, imgSize, imgSize);
    } else {
        drawGoldBadge(ctx, lang, hexCx, hexCy, hexRadius - 8);
    }
    ctx.restore();

    // 5. 右側面板標頭與圖二風格苦難模式切換膠囊
    let modeLabel = '';
    if (isLadder && ladderInfo) {
        const tierLabelFn = t(lang, 'monument_tier_label');
        const roman = toRomanNumeral(ladderInfo.activeLevel);
        modeLabel = ` - ${typeof tierLabelFn === 'function' ? tierLabelFn(roman) : roman}`;
    } else if (difficulty === 'hard') {
        modeLabel = ` - ${getText(lang, 'monument_agony', '苦難')}`;
    }

    ctx.fillStyle = colors.yellow;
    ctx.fillRect(tableX, 82, 4, 20);
    drawFittedText(ctx, lang, `${groupName.toUpperCase()}${modeLabel}`, tableX + 14, 92, isLadder ? 380 : 450, 20, colors.textMain, 'left', '900');

    if (isLadder) {
        const dateRange = formatActivityDateRange(targetGroup?.activityStartTs, targetGroup?.activityEndTs);
        const activityTitle = targetGroup?.activityName && targetGroup.activityName !== groupName ? targetGroup.activityName : '';
        const rightMeta = [activityTitle, dateRange ? `(${dateRange})` : ''].filter(Boolean).join(' ');
        if (rightMeta) {
            drawFittedText(ctx, lang, rightMeta, tableX + tableW, 92, 240, 11, colors.textSub, 'right', 'bold');
        }
        await renderStageLadderPanel(ctx, targetGroup, ladderInfo.activeLevel, ladderInfo.meta, lang, tableX, tableY, tableW, tableH);
    } else {
        drawAgonyTogglePill(ctx, lang, tableX + tableW, 92, difficulty === 'hard');
        await renderDefaultTablePanel(ctx, targetGroup, difficulty, lang, tableX, tableY, tableW);
    }

    // 6. 底部戰術微標與水印
    drawText(ctx, lang, `// ${getText(lang, 'img_update_time', 'UPDATED')}: ${updateTime}`, posterX, height - 18, 10, 'rgba(170, 178, 194, 0.55)', 'left', 'bold');

    ctx.save();
    ctx.font = `bold 11px "${family}"`;
    ctx.fillStyle = 'rgba(180, 186, 200, 0.45)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(getText(lang, 'bot_name', '終末地簽到小助手'), tableX + tableW, height - 14);
    ctx.restore();

    return {
        buffer: canvas.toBuffer('image/png'),
        groupName,
        activeLevel: ladderInfo ? ladderInfo.activeLevel : null,
    };
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('monument')
        .setDescription('查詢影拓豐碑通關進度 / View Umbral Monument progress')
        .setIntegrationTypes([ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall])
        .setContexts([InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel]),
        
    async execute(interaction) {
        await interaction.deferReply({ ephemeral: false });

        let lang = 'zh_Hant';
        try {
            const discordId = interaction.user.id;
            const user = await User.findByPk(discordId);
            lang = user?.language || 'zh_Hant';

            if (!user) {
                const embed = new EmbedBuilder()
                    .setColor(EMBED_COLOR)
                    .setTitle(t(lang, 'not_bound_title'))
                    .setDescription(t(lang, 'not_bound_desc'))
                    .setTimestamp();
                return interaction.editReply({ embeds: [embed] });
            }

            const result = await getIndieHardDetail(user);

            if (!result.success) {
                const embed = new EmbedBuilder()
                    .setColor(EMBED_COLOR)
                    .setTitle(t(lang, 'query_failed_title'))
                    .setDescription(result.message)
                    .setTimestamp();
                return interaction.editReply({ embeds: [embed] });
            }

            const indieHard = result.indieHard;

            if (!indieHard || !indieHard.indieHardGroups || indieHard.indieHardGroups.length === 0) {
                const embed = new EmbedBuilder()
                    .setColor(EMBED_COLOR)
                    .setTitle(t(lang, 'monument_no_data_title'))
                    .setDescription(t(lang, 'monument_no_data'))
                    .setTimestamp();
                return interaction.editReply({ embeds: [embed] });
            }

            const payload = await buildMonumentPayload(indieHard, 0, 'normal', lang);
            const message = await interaction.editReply({
                embeds: [payload.embed],
                files: [payload.attachment],
                components: payload.components,
            });

            setMonumentState(message.id, {
                userId: interaction.user.id,
                lang,
                indieHard,
                currentIndex: payload.currentIndex,
                difficulty: 'normal',
                ladderLevel: payload.activeLevel,
            });
            refreshControlsTimer(message);
        } catch (error) {
            console.error('[monument]', error);
            const embed = new EmbedBuilder()
                .setColor(EMBED_COLOR)
                .setTitle(t(lang, 'error_title'))
                .setDescription(t(lang, 'error_query'))
                .setTimestamp();
            await interaction.editReply({ embeds: [embed] });
        }
    },
    
    async handleButton(interaction, action) {
        const state = monumentViewState.get(interaction.message.id);
        const lang = resolveInteractionLang(interaction, state?.lang);
        if (!state || state.expiresAt < Date.now()) {
            clearMonumentState(interaction.message.id);
            return interaction.reply({
                content: getMonumentInteractionText(lang, 'monument_panel_expired'),
                ephemeral: true
            });
        }
        if (interaction.user.id !== state.userId) {
            return interaction.reply({
                content: getMonumentInteractionText(lang, 'monument_panel_owner_only'),
                ephemeral: true
            });
        }

        const groups = state.indieHard.indieHardGroups || [];
        let nextIndex = state.currentIndex;
        let nextDifficulty = state.difficulty || 'normal';
        let nextLadderLevel = state.ladderLevel ?? null;

        if (action === 'prevGroup') {
            nextIndex = clampIndex(state.currentIndex - 1, groups.length);
            nextLadderLevel = null;
        } else if (action === 'nextGroup') {
            nextIndex = clampIndex(state.currentIndex + 1, groups.length);
            nextLadderLevel = null;
        } else if (action === 'toggleDifficulty') {
            nextDifficulty = state.difficulty === 'hard' ? 'normal' : 'hard';
        } else if (action === 'prevLevel' || action === 'nextLevel') {
            const currentGroup = groups[state.currentIndex];
            if (isStageLadderGroup(currentGroup)) {
                const { activeLevel, meta } = resolveActiveLadderLevel(currentGroup, state.ladderLevel);
                const curIdx = meta.levels.indexOf(activeLevel);
                const delta = action === 'prevLevel' ? -1 : 1;
                const targetIdx = clampIndex(curIdx + delta, meta.levels.length);
                nextLadderLevel = meta.levels[targetIdx] ?? activeLevel;
            }
        }

        const payload = await buildMonumentPayload(state.indieHard, nextIndex, nextDifficulty, state.lang, nextLadderLevel);
        setMonumentState(interaction.message.id, {
            ...state,
            currentIndex: payload.currentIndex,
            difficulty: nextDifficulty,
            ladderLevel: payload.activeLevel,
        });
        await interaction.update({
            embeds: [payload.embed],
            files: [payload.attachment],
            components: payload.components,
        });
        
        refreshControlsTimer(interaction.message);
    },
    
    async handleSelectMenu(interaction, action) {
        if (action !== 'selectGroup' && action !== 'selectLevel') return;

        const state = monumentViewState.get(interaction.message.id);
        const lang = resolveInteractionLang(interaction, state?.lang);
        if (!state || state.expiresAt < Date.now()) {
            clearMonumentState(interaction.message.id);
            return interaction.reply({
                content: getMonumentInteractionText(lang, 'monument_panel_expired'),
                ephemeral: true
            });
        }
        if (interaction.user.id !== state.userId) {
            return interaction.reply({
                content: getMonumentInteractionText(lang, 'monument_panel_owner_only'),
                ephemeral: true
            });
        }

        const selected = Number.parseInt(interaction.values?.[0], 10);
        if (!Number.isInteger(selected)) {
            return interaction.reply({
                content: getMonumentInteractionText(lang, 'monument_panel_invalid_option'),
                ephemeral: true
            });
        }

        const groups = state.indieHard.indieHardGroups || [];
        const difficulty = state.difficulty || 'normal';
        let nextIndex = state.currentIndex;
        let nextLadderLevel = state.ladderLevel ?? null;

        if (action === 'selectGroup') {
            if (selected < 0 || selected >= groups.length) {
                return interaction.reply({
                    content: getMonumentInteractionText(lang, 'monument_panel_invalid_option'),
                    ephemeral: true
                });
            }
            nextIndex = selected;
            nextLadderLevel = null;
        } else if (action === 'selectLevel') {
            const currentGroup = groups[state.currentIndex];
            if (!isStageLadderGroup(currentGroup)) {
                return interaction.reply({
                    content: getMonumentInteractionText(lang, 'monument_panel_invalid_option'),
                    ephemeral: true
                });
            }
            const meta = getStageLadderMeta(currentGroup);
            if (!meta.levels.includes(selected)) {
                return interaction.reply({
                    content: getMonumentInteractionText(lang, 'monument_panel_invalid_option'),
                    ephemeral: true
                });
            }
            nextLadderLevel = selected;
        }

        const payload = await buildMonumentPayload(state.indieHard, nextIndex, difficulty, state.lang, nextLadderLevel);
        setMonumentState(interaction.message.id, {
            ...state,
            currentIndex: payload.currentIndex,
            ladderLevel: payload.activeLevel,
        });
        await interaction.update({
            embeds: [payload.embed],
            files: [payload.attachment],
            components: payload.components,
        });
        
        refreshControlsTimer(interaction.message);
    },
    _generateMonumentImage: generateMonumentImage,
    _buildMonumentPayload: buildMonumentPayload,
    _buildMonumentComponents: buildMonumentComponents,
    _isStageLadderGroup: isStageLadderGroup,
    _getStageLadderMeta: getStageLadderMeta,
    _computeTotalMonumentStats: computeTotalMonumentStats,
    _toRomanNumeral: toRomanNumeral,
};
