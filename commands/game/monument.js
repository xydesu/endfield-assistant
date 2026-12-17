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
    bg: '#FFFFFF',
    grid: '#E5E5E8',
    panelBg: '#F1F1F4',
    border: '#D5D5D8',
    yellow: '#F4D216',
    headerBg: '#E8E8E8',
    black: '#000000',
    badgeBg: '#11131A',
    textMain: '#101012',
    textSub: '#4F4F52',
    textLight: '#B0B0B5',
    progressBg: '#DADADA',
    green: '#2ecc71',
    red: '#e74c3c'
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

function drawStar(ctx, cx, cy, spikes, outerRadius, innerRadius, fill, stroke) {
    let rot = (Math.PI / 2) * 3;
    let x = cx;
    let y = cy;
    let step = Math.PI / spikes;

    ctx.beginPath();
    ctx.moveTo(cx, cy - outerRadius);
    for (let i = 0; i < spikes; i++) {
        x = cx + Math.cos(rot) * outerRadius;
        y = cy + Math.sin(rot) * outerRadius;
        ctx.lineTo(x, y);
        rot += step;

        x = cx + Math.cos(rot) * innerRadius;
        y = cy + Math.sin(rot) * innerRadius;
        ctx.lineTo(x, y);
        rot += step;
    }
    ctx.lineTo(cx, cy - outerRadius);
    ctx.closePath();
    if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
    }
    if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        ctx.stroke();
    }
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

function drawTechBar(ctx, x, y, w, h, progress, max, color) {
    const slant = 10;
    drawPolygon(ctx, [
        { x, y }, { x: x + w, y },
        { x: x + w - slant, y: y + h }, { x: x - slant, y: y + h }
    ], colors.progressBg);

    const safeMax = max > 0 ? max : 1;
    const fillWidth = Math.max(0, Math.min(w, (progress / safeMax) * w));
    if (fillWidth > 0) {
        drawPolygon(ctx, [
            { x, y }, { x: x + fillWidth, y },
            { x: x + fillWidth - slant, y: y + h }, { x: x - slant, y: y + h }
        ], color);
    }
}

// 備用金色六角形徽章 (若未加載到網路蝕刻章圖片時使用)
function drawGoldBadge(ctx, lang, x, y, size) {
    const points = [];
    for (let i = 0; i < 6; i++) {
        const angle = (i * Math.PI) / 3;
        points.push({
            x: x + size * Math.cos(angle),
            y: y + size * Math.sin(angle)
        });
    }
    drawPolygon(ctx, points, '#1A1C20', colors.yellow, 2);

    const innerPoints = [];
    for (let i = 0; i < 6; i++) {
        const angle = (i * Math.PI) / 3;
        innerPoints.push({
            x: x + (size - 4) * Math.cos(angle),
            y: y + (size - 4) * Math.sin(angle)
        });
    }
    drawPolygon(ctx, innerPoints, null, colors.yellow, 1);

    drawText(ctx, lang, '✦', x, y - 2, 16, colors.yellow, 'center', '900');
    drawText(ctx, lang, getText(lang, 'monument_plated', '蝕刻章已鍍層'), x + size + 15, y, 13, '#D4AF37', 'left', 'bold');
}

// 繪製關卡難度的通關狀態 Badge
function drawPassBadge(ctx, lang, isPass, x, y, isLocked = false) {
    const family = getFontFamily(lang);
    ctx.textBaseline = 'middle';
    ctx.font = `bold 12px "${family}"`;
    ctx.textAlign = 'center';

    const text = isPass 
        ? getText(lang, 'img_monument_pass', '已通關')
        : (isLocked ? getText(lang, 'monument_locked', '未解鎖') : getText(lang, 'img_monument_not_pass', '未通關'));

    const bw = 70;
    const bh = 22;
    const slant = 6;

    const bgFill = isPass ? colors.badgeBg : '#E5E5E8';
    const textFill = isPass ? colors.green : (isLocked ? '#7F7F84' : colors.textLight);

    drawPolygon(ctx, [
        { x: x - bw / 2 + slant, y: y - bh / 2 },
        { x: x + bw / 2, y: y - bh / 2 },
        { x: x + bw / 2 - slant, y: y + bh / 2 },
        { x: x - bw / 2, y: y + bh / 2 }
    ], bgFill);

    ctx.fillStyle = textFill;
    ctx.fillText(text, x, y);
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
    const cardSize = 42;
    const gap = 6;
    const list = chars.slice(0, 4);

    for (let cIdx = 0; cIdx < list.length; cIdx++) {
        const char = list[cIdx];
        const cardX = startX + cIdx * (cardSize + gap);
        const cardY = rowCenterY - cardSize / 2;

        ctx.save();
        ctx.fillStyle = '#2C3038';
        drawRoundedRect(ctx, cardX, cardY, cardSize, cardSize, 4, true, false);
        ctx.clip();

        const avatarImg = await loadCachedImage(char.avatarUrl);
        if (avatarImg) {
            ctx.drawImage(avatarImg, cardX, cardY, cardSize, cardSize);
        } else {
            drawText(ctx, lang, '?', cardX + cardSize / 2, cardY + cardSize / 2, 14, '#FFFFFF', 'center', 'bold');
        }
        ctx.restore();

        const rarityVal = char.rarity?.value || char.rarity?.key?.replace('rarity_', '') || '4';
        const rarityColor = RARITY_COLORS[rarityVal] || '#B0B0B5';
        ctx.fillStyle = rarityColor;
        ctx.fillRect(cardX, cardY + cardSize - 2.5, cardSize, 2.5);

        if (char.property && char.property.key) {
            await drawPropertyIcon(ctx, cardX + 2, cardY + 2, 11, char.property.key);
        }

        if (char.level != null) {
            ctx.fillStyle = 'rgba(17, 19, 26, 0.75)';
            ctx.fillRect(cardX, cardY + cardSize - 12.5, 17, 10);
            ctx.fillStyle = '#FFFFFF';
            ctx.font = 'bold 8px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(char.level.toString(), cardX + 8.5, cardY + cardSize - 7.5);
        }

        if (char.potentialLevel != null) {
            const potentialVal = Number.parseInt(char.potentialLevel, 10);
            const potImg = await getPotentialImage(potentialVal);
            if (potImg) {
                ctx.drawImage(potImg, cardX + cardSize - 11, cardY + cardSize - 14, 10, 10);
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

async function renderDefaultTablePanel(ctx, targetGroup, difficulty, lang, tableX, tableY, tableW, tableH) {
    drawPolygon(ctx, [
        { x: tableX, y: tableY }, { x: tableX + tableW, y: tableY },
        { x: tableX + tableW, y: tableY + tableH }, { x: tableX, y: tableY + tableH }
    ], colors.panelBg, colors.border, 2);

    const headerHeight = 45;
    drawPolygon(ctx, [
        { x: tableX, y: tableY }, { x: tableX + tableW, y: tableY },
        { x: tableX + tableW, y: tableY + headerHeight }, { x: tableX, y: tableY + headerHeight }
    ], colors.headerBg);

    ctx.beginPath();
    ctx.moveTo(tableX, tableY + headerHeight);
    ctx.lineTo(tableX + tableW, tableY + headerHeight);
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    const colX = [tableX + 25, tableX + 225, tableX + 285, tableX + 540];
    const headers = [
        getText(lang, 'monument_best_record', '最佳通關紀錄'),
        getText(lang, 'monument_pass_time', '通關時間'),
        getText(lang, 'monument_lineup', '通關陣容'),
        getText(lang, 'monument_status', '狀態')
    ];
    drawText(ctx, lang, headers[0], colX[0], tableY + 23, 13, colors.textMain, 'left', 'bold');
    drawText(ctx, lang, headers[1], colX[1], tableY + 23, 13, colors.textMain, 'center', 'bold');
    drawText(ctx, lang, headers[2], colX[2], tableY + 23, 13, colors.textMain, 'left', 'bold');
    drawText(ctx, lang, headers[3], colX[3], tableY + 23, 13, colors.textMain, 'center', 'bold');

    const dungeons = targetGroup?.dungeonGroups || [];
    const maxRows = Math.max(6, dungeons.length);
    const rowHeight = Math.floor((tableH - headerHeight) / maxRows);

    for (let index = 0; index < maxRows; index++) {
        const rowCenterY = tableY + headerHeight + (rowHeight / 2) + (index * rowHeight);
        const dungeon = dungeons[index];

        if (dungeon) {
            const currentDungeon = difficulty === 'hard' ? dungeon.hardDungeon : dungeon.normalDungeon;

            if (currentDungeon) {
                const isPass = currentDungeon.isPass || false;
                const record = currentDungeon.bestRecord;
                const displayName = (currentDungeon.name || '').replace(/·苦難$/, '').replace(/·Agony$/, '');

                drawFittedText(ctx, lang, displayName, colX[0], rowCenterY - 11, 165, 14, colors.textMain, 'left', 'bold');
                if (isPass && record?.ts) {
                    drawText(ctx, lang, formatTimestamp(record.ts), colX[0], rowCenterY + 12, 11, colors.textLight);
                } else {
                    drawText(ctx, lang, '-', colX[0], rowCenterY + 12, 11, colors.textLight);
                }

                if (isPass && record?.passTs != null) {
                    drawText(ctx, lang, `⏱️ ${formatPassTime(record.passTs)}`, colX[1], rowCenterY, 13, colors.textMain, 'center', 'bold');
                } else {
                    drawText(ctx, lang, '-', colX[1], rowCenterY, 13, colors.textLight, 'center');
                }

                if (isPass && record && Array.isArray(record.chars) && record.chars.length > 0) {
                    await drawLineupChars(ctx, lang, record.chars, colX[2], rowCenterY);
                } else {
                    drawText(ctx, lang, '-', colX[2], rowCenterY, 13, colors.textLight);
                }

                drawPassBadge(ctx, lang, isPass, colX[3], rowCenterY);
            } else {
                drawText(ctx, lang, '-', colX[0], rowCenterY, 13, colors.textLight);
                drawText(ctx, lang, '-', colX[1], rowCenterY, 13, colors.textLight, 'center');
                drawText(ctx, lang, '-', colX[2], rowCenterY, 13, colors.textLight);
                drawText(ctx, lang, '-', colX[3], rowCenterY, 13, colors.textLight, 'center');
            }
        } else {
            drawText(ctx, lang, '-', colX[0], rowCenterY, 13, colors.textLight);
            drawText(ctx, lang, '-', colX[1], rowCenterY, 13, colors.textLight, 'center');
            drawText(ctx, lang, '-', colX[2], rowCenterY, 13, colors.textLight);
            drawText(ctx, lang, '-', colX[3], rowCenterY, 13, colors.textLight, 'center');
        }

        if (index < maxRows - 1) {
            ctx.setLineDash([2, 4]);
            ctx.beginPath();
            ctx.moveTo(tableX + 20, rowCenterY + (rowHeight / 2));
            ctx.lineTo(tableX + tableW - 20, rowCenterY + (rowHeight / 2));
            ctx.strokeStyle = colors.border;
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.setLineDash([]);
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
    // Block 1: 頂部極簡階梯進度條與 I~VIII 難度方塊 (y: tableY .. tableY + 63)
    const stripBoxH = 63;
    drawPolygon(ctx, [
        { x: tableX, y: tableY }, { x: tableX + tableW, y: tableY },
        { x: tableX + tableW, y: tableY + stripBoxH }, { x: tableX, y: tableY + stripBoxH }
    ], colors.panelBg, colors.border, 2);

    // 頂緣 4px 階段進度條
    const ratio = meta.totalStages > 0 ? Math.max(0, Math.min(1, meta.passedStages / meta.totalStages)) : 0;
    ctx.fillStyle = colors.progressBg;
    ctx.fillRect(tableX + 1, tableY + 1, tableW - 2, 4);
    if (ratio > 0) {
        ctx.fillStyle = colors.yellow;
        ctx.fillRect(tableX + 1, tableY + 1, Math.round((tableW - 2) * ratio), 4);
    }

    // 左側階段計數
    drawFittedText(ctx, lang, getText(lang, 'monument_tier_progress', '階段通關進度'), tableX + 14, tableY + 23, 72, 10, colors.textSub, 'left', 'bold');
    drawText(ctx, lang, `${meta.passedStages} / ${meta.totalStages}`, tableX + 14, tableY + 42, 14, colors.textMain, 'left', '900');

    // 右側 I ~ VIII 極簡黑灰黃難度條
    const tiers = meta.tierSummaries;
    if (tiers.length > 0) {
        const stripX = tableX + 94;
        const stripY = tableY + 13;
        const stripW = tableW - 108;
        const gap = 6;
        const badgeW = Math.min(62, Math.floor((stripW - gap * (tiers.length - 1)) / tiers.length));
        const totalStripW = tiers.length * badgeW + (tiers.length - 1) * gap;
        const startX = stripX + Math.max(0, stripW - totalStripW);
        const badgeH = 40;

        tiers.forEach((tier, idx) => {
            const bx = startX + idx * (badgeW + gap);
            const isSelected = tier.level === activeLevel;
            const allPass = tier.totalCount > 0 && tier.passCount === tier.totalCount;
            const partialPass = tier.passCount > 0 && tier.passCount < tier.totalCount;

            let fill = '#E5E5E8';
            let stroke = '#D0D0D5';
            let romanColor = '#8E8E94';
            let subColor = '#9A9AA0';
            let accentColor = null;

            if (isSelected) {
                fill = '#11131A';
                stroke = '#11131A';
                romanColor = colors.yellow;
                subColor = allPass ? '#FFFFFF' : '#D5D5D8';
                accentColor = colors.yellow;
            } else if (allPass) {
                fill = '#FFFFFF';
                stroke = '#CFCFD5';
                romanColor = '#101012';
                subColor = '#4F4F52';
                accentColor = tier.isKeyLevel ? '#11131A' : '#B8BCC4';
            } else if (partialPass) {
                fill = '#FFFFFF';
                stroke = '#CFCFD5';
                romanColor = '#101012';
                subColor = '#B45309';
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
                ctx.fillStyle = isSelected ? colors.yellow : '#11131A';
                ctx.beginPath();
                ctx.arc(bx + badgeW - 8, stripY + 8, 2.2, 0, Math.PI * 2);
                ctx.fill();
            }

            drawText(ctx, lang, tier.roman, bx + badgeW / 2, stripY + 14, 13, romanColor, 'center', '900');
            const subLabel = allPass ? `✓ ${tier.passCount}/${tier.totalCount}` : `${tier.passCount}/${tier.totalCount}`;
            drawText(ctx, lang, subLabel, bx + badgeW / 2, stripY + 29, 9, subColor, 'center', 'bold');
            ctx.restore();
        });
    }

    // Block 2: 選定難度 Boss 關卡明細表格
    const selectedTier = meta.tierSummaries.find(t => t.level === activeLevel);
    const entries = selectedTier ? selectedTier.entries : (targetGroup?.dungeonGroups || []).map(dg => ({ dungeonGroup: dg, dungeon: null }));
    const rowCount = Math.max(entries.length, 2);
    const detailY = tableY + stripBoxH + 12;
    const detailHeaderH = 40;
    const detailRowH = rowCount <= 2 ? 83 : 76;
    const detailH = detailHeaderH + rowCount * detailRowH;

    drawPolygon(ctx, [
        { x: tableX, y: detailY }, { x: tableX + tableW, y: detailY },
        { x: tableX + tableW, y: detailY + detailH }, { x: tableX, y: detailY + detailH }
    ], colors.panelBg, colors.border, 2);

    drawPolygon(ctx, [
        { x: tableX, y: detailY }, { x: tableX + tableW, y: detailY },
        { x: tableX + tableW, y: detailY + detailHeaderH }, { x: tableX, y: detailY + detailHeaderH }
    ], colors.headerBg);

    ctx.beginPath();
    ctx.moveTo(tableX, detailY + detailHeaderH);
    ctx.lineTo(tableX + tableW, detailY + detailHeaderH);
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    const colX = [tableX + 25, tableX + 225, tableX + 285, tableX + 540];
    const headers = [
        getText(lang, 'monument_best_record', '最佳通關紀錄'),
        getText(lang, 'monument_pass_time', '通關時間'),
        getText(lang, 'monument_lineup', '通關陣容'),
        getText(lang, 'monument_status', '狀態')
    ];
    drawText(ctx, lang, headers[0], colX[0], detailY + 20, 13, colors.textMain, 'left', 'bold');
    drawText(ctx, lang, headers[1], colX[1], detailY + 20, 13, colors.textMain, 'center', 'bold');
    drawText(ctx, lang, headers[2], colX[2], detailY + 20, 13, colors.textMain, 'left', 'bold');
    drawText(ctx, lang, headers[3], colX[3], detailY + 20, 13, colors.textMain, 'center', 'bold');

    const bodyTop = detailY + detailHeaderH;
    const roman = toRomanNumeral(activeLevel);

    for (let index = 0; index < entries.length; index++) {
        const { dungeonGroup: dg, dungeon: dun } = entries[index];
        const rowCenterY = bodyTop + (detailRowH / 2) + (index * detailRowH);
        const isPass = dun?.isPass || false;
        const isLocked = dun ? dun.isUnlocked === false : false;
        const record = dun?.bestRecord;
        const displayName = dun?.name || `${dg?.name || '-'}${roman}`;

        drawFittedText(ctx, lang, displayName, colX[0], rowCenterY - 11, 168, 14, colors.textMain, 'left', 'bold');

        if (isPass && record?.ts) {
            drawText(ctx, lang, formatTimestamp(record.ts), colX[0], rowCenterY + 12, 11, colors.textSub);
        } else if (dun?.recommendLevel != null) {
            const recFn = t(lang, 'monument_recommend_lv');
            const recText = typeof recFn === 'function' ? recFn(dun.recommendLevel) : `Lv.${dun.recommendLevel}`;
            drawText(ctx, lang, recText, colX[0], rowCenterY + 12, 11, colors.textSub);
        } else {
            drawText(ctx, lang, '-', colX[0], rowCenterY + 12, 11, colors.textLight);
        }

        if (isPass && record?.passTs != null) {
            drawText(ctx, lang, `⏱️ ${formatPassTime(record.passTs)}`, colX[1], rowCenterY, 13, colors.textMain, 'center', 'bold');
        } else {
            drawText(ctx, lang, '-', colX[1], rowCenterY, 13, colors.textLight, 'center');
        }

        if (isPass && record && Array.isArray(record.chars) && record.chars.length > 0) {
            await drawLineupChars(ctx, lang, record.chars, colX[2], rowCenterY);
        } else if (isPass && !record) {
            drawFittedText(ctx, lang, getText(lang, 'monument_no_tier_record', '非關鍵難度無陣容紀錄'), colX[2], rowCenterY, 195, 11, colors.textSub, 'left', 'normal');
        } else {
            drawText(ctx, lang, '-', colX[2], rowCenterY, 13, colors.textLight);
        }

        drawPassBadge(ctx, lang, isPass, colX[3], rowCenterY, isLocked);

        if (index < entries.length - 1) {
            ctx.setLineDash([2, 4]);
            ctx.beginPath();
            ctx.moveTo(tableX + 20, rowCenterY + (detailRowH / 2));
            ctx.lineTo(tableX + tableW - 20, rowCenterY + (detailRowH / 2));
            ctx.strokeStyle = colors.border;
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.setLineDash([]);
        }
    }

    // Block 3: 底部關鍵難度 (III / V / VIII) 紀錄總覽，對齊左側面板底緣 (y = 560)
    const keyTiers = meta.tierSummaries.filter(tier => tier.isKeyLevel);
    if (keyTiers.length > 0) {
        const keyPanelY = detailY + detailH + 12;
        const keyPanelH = Math.max(168, (tableY + tableH) - keyPanelY);
        const keyHeaderH = 34;

        drawPolygon(ctx, [
            { x: tableX, y: keyPanelY }, { x: tableX + tableW, y: keyPanelY },
            { x: tableX + tableW, y: keyPanelY + keyPanelH }, { x: tableX, y: keyPanelY + keyPanelH }
        ], colors.panelBg, colors.border, 2);

        drawPolygon(ctx, [
            { x: tableX, y: keyPanelY }, { x: tableX + tableW, y: keyPanelY },
            { x: tableX + tableW, y: keyPanelY + keyHeaderH }, { x: tableX, y: keyPanelY + keyHeaderH }
        ], colors.headerBg);

        ctx.beginPath();
        ctx.moveTo(tableX, keyPanelY + keyHeaderH);
        ctx.lineTo(tableX + tableW, keyPanelY + keyHeaderH);
        ctx.strokeStyle = colors.border;
        ctx.lineWidth = 1;
        ctx.stroke();

        drawText(ctx, lang, getText(lang, 'monument_key_summary_title', '關鍵難度紀錄總覽'), tableX + 20, keyPanelY + 17, 12, colors.textMain, 'left', 'bold');
        drawText(ctx, lang, keyTiers.map(kt => kt.roman).join(' / '), tableX + tableW - 20, keyPanelY + 17, 11, colors.textSub, 'right', 'bold');

        const cardsPadX = 16;
        const cardsPadY = 12;
        const cardGap = 12;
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
            ctx.fillStyle = '#FFFFFF';
            ctx.strokeStyle = isCurrent ? '#11131A' : colors.border;
            ctx.lineWidth = isCurrent ? 2 : 1;
            drawRoundedRect(ctx, cx, cardY, cardW, cardH, 4, true, true);

            const subHeadH = 26;
            ctx.save();
            ctx.beginPath();
            ctx.rect(cx + 1, cardY + 1, cardW - 2, subHeadH);
            ctx.clip();
            ctx.fillStyle = isCurrent ? '#11131A' : '#E8E8EC';
            ctx.fillRect(cx + 1, cardY + 1, cardW - 2, subHeadH);
            ctx.restore();

            if (isCurrent) {
                ctx.fillStyle = colors.yellow;
                ctx.fillRect(cx + 1, cardY + 1, 4, subHeadH);
            }

            const titleText = typeof tierLabelFn === 'function' ? tierLabelFn(kt.roman) : `Tier ${kt.roman}`;
            drawText(ctx, lang, titleText, cx + 11, cardY + subHeadH / 2 + 1, 11, isCurrent ? colors.yellow : colors.textMain, 'left', '900');
            drawText(
                ctx,
                lang,
                `${kt.passCount}/${kt.totalCount}`,
                cx + cardW - 10,
                cardY + subHeadH / 2 + 1,
                10,
                allPass ? (isCurrent ? colors.green : '#1E8449') : (isCurrent ? '#D5D5D8' : colors.textSub),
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

                // 左側狀態細條
                ctx.fillStyle = isPass ? '#11131A' : '#DADADE';
                ctx.fillRect(cx + 8, by + 7, 3, bossSlotH - 14);

                drawFittedText(ctx, lang, bossShort, cx + 16, by + 13, cardW - 72, 11, colors.textMain, 'left', 'bold');
                const timeStr = isPass && rec?.passTs != null ? formatPassTime(rec.passTs) : '--:--';
                drawText(ctx, lang, timeStr, cx + cardW - 10, by + 13, 12, isPass ? colors.textMain : colors.textLight, 'right', '900');

                const subLeft = isPass && rec?.ts ? formatShortDate(rec.ts) : '-';
                const subRight = isPass
                    ? getText(lang, 'img_monument_pass', '已通關')
                    : (isLocked ? getText(lang, 'monument_locked', '未解鎖') : getText(lang, 'img_monument_not_pass', '未通關'));
                drawText(ctx, lang, subLeft, cx + 16, by + 29, 9, colors.textSub, 'left', 'normal');
                drawText(ctx, lang, subRight, cx + cardW - 10, by + 29, 9, isPass ? '#1E8449' : colors.textLight, 'right', 'bold');

                if (bIdx < kt.entries.length - 1) {
                    ctx.beginPath();
                    ctx.moveTo(cx + 8, by + bossSlotH);
                    ctx.lineTo(cx + cardW - 8, by + bossSlotH);
                    ctx.strokeStyle = '#ECECF0';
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

    const tableX = 360;
    const tableY = 85;
    const tableW = 600;
    let tableH = 495;
    if (isLadder) {
        const bossCount = Math.max(targetGroup?.dungeonGroups?.length || 0, 2);
        const detailH = 40 + bossCount * (bossCount <= 2 ? 83 : 76);
        const hasKey = ladderInfo.meta.tierSummaries.some(t => t.isKeyLevel);
        const keyPanelH = hasKey ? Math.max(168, 42 + bossCount * 44 + 48) : 0;
        // <=2 個 Boss 時右側底緣對齊左側面板底緣 (y = 560 -> tableH = 475)
        tableH = bossCount <= 2
            ? (hasKey ? 475 : 63 + 12 + detailH)
            : (63 + 12 + detailH + (hasKey ? 12 + keyPanelH : 0));
    } else {
        const dungeonCount = targetGroup?.dungeonGroups?.length || 0;
        if (dungeonCount > 6) {
            tableH = 45 + dungeonCount * 75;
        }
    }

    const width = 1000;
    const height = Math.max(620, tableY + tableH + 40);
    const scale = 2; // 雙倍 Retina 高清渲染
    const canvas = createCanvas(width * scale, height * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);

    // 1. 計算總通關數據（涵蓋一般系列與階梯難度系列）
    const { totalPass, totalCount, isAllCleared } = computeTotalMonumentStats(groups);

    const updatedAt = new Date();
    const updateTime = updatedAt.toLocaleString(lang === 'ja' ? 'ja-JP' : lang === 'en' ? 'en-US' : 'zh-TW', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    });

    // 2. 繪製背景與網格
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i < height; i += 40) {
        ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(width, i); ctx.stroke();
    }
    for (let i = 0; i < width; i += 40) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, height); ctx.stroke();
    }

    // 3. 左上角標題裝飾區塊
    drawPolygon(ctx, [{ x: 40, y: 40 }, { x: 320, y: 40 }, { x: 320, y: 110 }, { x: 300, y: 130 }, { x: 40, y: 130 }], colors.yellow);
    drawText(ctx, lang, getText(lang, 'img_monument_overview', '影拓豐碑總覽'), 55, 65, 14, colors.black, 'left', '900');

    const family = getFontFamily(lang);
    ctx.font = `900 48px "${family}"`;
    const passText = `${totalPass}`;
    const passWidth = ctx.measureText(passText).width;
    drawText(ctx, lang, passText, 50, 100, 48, colors.black, 'left', '900');
    drawText(ctx, lang, `/ ${totalCount}`, Math.max(120, 50 + passWidth + 10), 108, 18, colors.black, 'left', 'bold');

    ctx.save();
    ctx.beginPath(); ctx.rect(220, 40, 100, 90); ctx.clip();
    ctx.strokeStyle = colors.black; ctx.lineWidth = 6;
    for (let i = 200; i < 350; i += 15) {
        ctx.beginPath(); ctx.moveTo(i, 40); ctx.lineTo(i - 40, 130); ctx.stroke();
    }
    ctx.restore();

    // 4. 左側資訊面板
    drawPolygon(ctx, [{ x: 40, y: 145 }, { x: 320, y: 145 }, { x: 320, y: 560 }, { x: 40, y: 560 }], colors.panelBg, colors.border, 2);

    // 繪製直立大封面海報 (寬 260，高 325，4:5 比例)
    if (targetGroup?.pic) {
        const bannerImg = await loadCachedImage(targetGroup.pic);
        if (bannerImg) {
            ctx.drawImage(bannerImg, 50, 155, 260, 325);
        }
    }

    // 繪製實體蝕刻章與系列狀態 (放置於海報下方的並列空間)
    const achieve = targetGroup?.achieve;
    let hasDrawnBadge = false;
    if (achieve && achieve.achievementData) {
        const isPlated = achieve.isPlated || false;
        const iconUrl = isPlated ? achieve.achievementData.platedIcon : achieve.achievementData.initIcon;
        if (iconUrl) {
            const badgeImg = await loadCachedImage(iconUrl);
            if (badgeImg) {
                ctx.drawImage(badgeImg, 60, 496, 48, 48);
                hasDrawnBadge = true;
                
                const statusText = isPlated 
                    ? getText(lang, 'monument_plated', '蝕刻章已鍍層') 
                    : getText(lang, 'monument_not_plated', '蝕刻章未鍍層');
                
                drawText(ctx, lang, groupName, 120, 506, 15, colors.textMain, 'left', 'bold');
                
                const badgeX = 120;
                const badgeY = 519;
                const badgeW = 95;
                const badgeH = 17;
                
                ctx.save();
                ctx.fillStyle = isPlated ? '#11131A' : '#E5E5E8';
                drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 3, true, false);
                
                const textColor = isPlated ? '#F4D216' : '#7F7F84';
                drawText(ctx, lang, statusText, badgeX + badgeW / 2, badgeY + badgeH / 2, 10, textColor, 'center', 'bold');
                ctx.restore();
            }
        }
    }

    if (!hasDrawnBadge) {
        if (isAllCleared) {
            drawGoldBadge(ctx, lang, 84, 520, 20);
            drawText(ctx, lang, groupName, 124, 500, 14, colors.textMain, 'left', 'bold');
        } else {
            drawText(ctx, lang, groupName, 60, 520, 16, colors.textMain, 'left', 'bold');
        }
    }

    // 更新時間靠右下角對齊
    drawText(ctx, lang, `${getText(lang, 'img_update_time', 'Updated')}: ${updateTime}`, 305, 540, 10, colors.textSub, 'right');

    // 5. 右側表格面板
    let modeLabel = '';
    if (isLadder && ladderInfo) {
        const tierLabelFn = t(lang, 'monument_tier_label');
        const roman = toRomanNumeral(ladderInfo.activeLevel);
        modeLabel = ` - ${typeof tierLabelFn === 'function' ? tierLabelFn(roman) : roman}`;
    } else if (difficulty === 'hard') {
        modeLabel = ` - ${getText(lang, 'monument_agony', '苦難')}`;
    }

    drawFittedText(ctx, lang, `// ${groupName.toUpperCase()}${modeLabel}`, 360, 60, 340, 20, colors.textMain, 'left', '900');

    if (isLadder) {
        const dateRange = formatActivityDateRange(targetGroup?.activityStartTs, targetGroup?.activityEndTs);
        const activityTitle = targetGroup?.activityName && targetGroup.activityName !== groupName ? targetGroup.activityName : '';
        const rightMeta = [activityTitle, dateRange ? `(${dateRange})` : ''].filter(Boolean).join(' ');
        if (rightMeta) {
            drawFittedText(ctx, lang, rightMeta, tableX + tableW, 62, 240, 11, colors.textSub, 'right', 'bold');
        }
        await renderStageLadderPanel(ctx, targetGroup, ladderInfo.activeLevel, ladderInfo.meta, lang, tableX, tableY, tableW, tableH);
    } else {
        await renderDefaultTablePanel(ctx, targetGroup, difficulty, lang, tableX, tableY, tableW, tableH);
    }

    // 6. 水印
    ctx.save();
    ctx.font = `bold 12px "${getFontFamily(lang)}"`;
    ctx.fillStyle = 'rgba(79, 79, 82, 0.4)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(getText(lang, 'bot_name', '終末地簽到小助手'), width - 20, height - 10);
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
