/**
 * @file verify_data_render.js
 * @description 自動化驗證資料快照結構與圖卡渲染穩定性
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const PROJ_ROOT = path.resolve(__dirname, '..');
const dataJsonPath = path.join(PROJ_ROOT, 'data', 'data.json');
const indieJsonPath = path.join(PROJ_ROOT, 'data', 'indie-hard.json');

async function testDataSnapshots() {
    console.log('1. 驗證資料快照檔案存在性與基本結構...');
    assert(fs.existsSync(dataJsonPath), 'data/data.json 必須存在');
    assert(fs.existsSync(indieJsonPath), 'data/indie-hard.json 必須存在');

    const dataJson = JSON.parse(fs.readFileSync(dataJsonPath, 'utf8'));
    const indieJson = JSON.parse(fs.readFileSync(indieJsonPath, 'utf8'));

    assert(dataJson.code === 0, 'data.json code 必須為 0');
    assert(dataJson.data && dataJson.data.detail, 'data.json 必須包含 data.detail');
    assert(Array.isArray(dataJson.data.detail.chars), 'detail.chars 必須為陣列');
    assert(dataJson.data.detail.chars.length > 0, 'detail.chars 幹員數量不可為 0');

    assert(indieJson.code === 0, 'indie-hard.json code 必須為 0');
    assert(indieJson.data && indieJson.data.indieHard, 'indie-hard.json 必須包含 data.indieHard');
    assert(Array.isArray(indieJson.data.indieHard.indieHardGroups), 'indieHardGroups 必須為陣列');

    console.log(`✅ 快照驗證通過：幹員數量 = ${dataJson.data.detail.chars.length}，影拓豐碑組數 = ${indieJson.data.indieHard.indieHardGroups.length}`);
    return { dataJson, indieJson };
}

async function testOperatorsCanvasRender(dataJson) {
    console.log('\n2. 驗證幹員列表 Canvas 繪圖渲染 (operatorsCanvas)...');
    const { renderOperatorsCanvas } = require('../utils/operatorsCanvas');
    const chars = dataJson.data.detail.chars;

    const buffer = await renderOperatorsCanvas(chars, {
        uid: '4866844507',
        serverId: '2',
        botName: '終末地助手',
        lang: 'zh_Hant'
    });

    assert(Buffer.isBuffer(buffer), 'renderOperatorsCanvas 必須回傳 Buffer');
    assert(buffer.length > 100000, `生成的幹員名冊圖卡 Buffer 應大於 100KB (實際: ${buffer.length} bytes)`);

    console.log(`✅ 幹員列表 Canvas 繪圖測試通過！(大小: ${buffer.length} bytes)`);
}

async function testCharCanvasRender(dataJson) {
    console.log('\n3. 驗證幹員 Canvas 詳細配置圖卡渲染 (charRender)...');
    const { renderCharacter } = require('../utils/charRender');
    const chars = dataJson.data.detail.chars;

    // 隨機抽測前 3 位幹員
    const testCount = Math.min(3, chars.length);
    for (let i = 0; i < testCount; i++) {
        const char = chars[i];
        const charName = char.charData?.name || `Index_${i}`;
        console.log(`   正在測試幹員 [${charName}] 繪製...`);
        const buffer = await renderCharacter(char, 'zh_Hant');
        assert(Buffer.isBuffer(buffer), '繪圖結果必須為 Buffer');
        assert(buffer.length > 50000, '生成的圖卡 Buffer 應大於 50KB');
        console.log(`   ✅ [${charName}] 繪製成功 (大小: ${buffer.length} bytes)`);
    }

    console.log('✅ 幹員詳細配置繪圖渲染測試通過！');
}

async function testMonumentLogic(indieJson) {
    console.log('\n4. 驗證影拓豐碑資料解析與圖卡渲染邏輯...');
    const groups = indieJson.data.indieHard.indieHardGroups;
    assert(groups.length > 0, '影拓豐碑關卡組不可為空');

    let totalDungeons = 0;
    for (const group of groups) {
        assert(group.name, '關卡組必須有名稱');
        if (Array.isArray(group.dungeonGroups)) {
            totalDungeons += group.dungeonGroups.length;
        }
    }

    const monument = require('../commands/game/monument');
    const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const assertValidMonumentPng = (card, label) => {
        assert(card && Buffer.isBuffer(card.buffer), `${label}: 必須回傳 Buffer`);
        assert(card.buffer.length > 50000, `${label}: 圖卡大小異常 (${card.buffer.length} bytes)`);
        assert(card.buffer.subarray(0, 8).equals(PNG_MAGIC), `${label}: 檔頭必須為有效 PNG`);
    };

    const ladderIdx = groups.findIndex(g => monument._isStageLadderGroup(g));
    assert(ladderIdx !== -1, '最新快照應包含階梯難度影拓豐碑系列 (如暴君武裝)');
    const ladderGroup = groups[ladderIdx];
    const ladderMeta = monument._getStageLadderMeta(ladderGroup);
    assert.deepStrictEqual(ladderMeta.levels, [1, 2, 3, 4, 5, 6, 7, 8], '暴君武裝應包含 I~VIII 八個難度');
    assert.strictEqual(monument._toRomanNumeral(8), 'VIII');
    assert.strictEqual(ladderMeta.defaultLevel, 8, '全通關快照預設應選定難度 VIII');

    const totalStats = monument._computeTotalMonumentStats(groups);
    assert(totalStats.totalCount >= 16, `總關卡數應包含階梯難度關卡 (實際: ${totalStats.totalCount})`);

    // 測試階梯難度（關鍵難度 VIII、非關鍵難度 I）與一般難度圖卡渲染
    const cardLadder8 = await monument._generateMonumentImage(indieJson.data.indieHard, ladderIdx, 'normal', 'zh_Hant', { ladderLevel: 8 });
    assertValidMonumentPng(cardLadder8, '暴君武裝 VIII');
    assert.strictEqual(cardLadder8.activeLevel, 8);

    const cardLadder1 = await monument._generateMonumentImage(indieJson.data.indieHard, ladderIdx, 'normal', 'en', { ladderLevel: 1 });
    assertValidMonumentPng(cardLadder1, '暴君武裝 I (英文/非關鍵難度)');
    assert.strictEqual(cardLadder1.activeLevel, 1);

    // 測試未通關與未解鎖邊界資料渲染
    const mockIndieHard = JSON.parse(JSON.stringify(indieJson.data.indieHard));
    mockIndieHard.indieHardGroups[ladderIdx].dungeonGroups[1].dungeons.forEach(dun => {
        if (dun.difficultyLevel >= 4) {
            dun.isPass = false;
            dun.bestRecord = null;
            if (dun.difficultyLevel >= 7) dun.isUnlocked = false;
        }
    });
    const mockMeta = monument._getStageLadderMeta(mockIndieHard.indieHardGroups[ladderIdx]);
    assert.strictEqual(mockMeta.defaultLevel, 8, '若第一關已通關 VIII 而第二關僅通關 III，預設仍取最高有紀錄難度 VIII');
    const cardPartial = await monument._generateMonumentImage(mockIndieHard, ladderIdx, 'normal', 'ja', { ladderLevel: 7 });
    assertValidMonumentPng(cardPartial, '暴君武裝部分未解鎖邊界渲染');

    // 測試互動組件與 Embed Payload 建構
    const ladderPayload = await monument._buildMonumentPayload(indieJson.data.indieHard, ladderIdx, 'normal', 'zh_Hant', 5);
    assert.strictEqual(ladderPayload.activeLevel, 5);
    assert.strictEqual(ladderPayload.components.length, 3, '階梯難度系列應回傳 3 列互動組件 (系列選單 + 難度選單 + 導航按鈕)');

    const defaultIdx = groups.findIndex(g => !monument._isStageLadderGroup(g));
    if (defaultIdx !== -1) {
        const cardNormal = await monument._generateMonumentImage(indieJson.data.indieHard, defaultIdx, 'normal', 'zh_Hant');
        const cardHard = await monument._generateMonumentImage(indieJson.data.indieHard, defaultIdx, 'hard', 'zh_Hans');
        assertValidMonumentPng(cardNormal, '一般系列普通難度');
        assertValidMonumentPng(cardHard, '一般系列苦難難度');

        const defaultPayload = await monument._buildMonumentPayload(indieJson.data.indieHard, defaultIdx, 'hard', 'zh_Hant');
        assert.strictEqual(defaultPayload.components.length, 2, '一般系列應維持 2 列互動組件');
    }

    console.log(`✅ 影拓豐碑結構與渲染正常：共 ${groups.length} 組區域，累計 ${totalDungeons} 關卡組，總難度關卡 ${totalStats.totalPass}/${totalStats.totalCount}！`);
}

async function testExploreCanvasRender(dataJson) {
    console.log('\n5. 驗證區域探索進度圖卡渲染 (explore)...');
    const { _generateExploreImage } = require('../commands/game/explore');
    const domains = dataJson.data.detail.domain;
    assert(Array.isArray(domains) && domains.length > 0, 'detail.domain 必須為非空陣列');

    const wulingDomain = domains.find(d => d.name === '武陵') || domains[0];
    console.log(`   正在測試探索圖卡 [${wulingDomain.name}] (Page 1) 繪製...`);
    const cardPage1 = await _generateExploreImage(wulingDomain, 'ja', 1);
    assert(cardPage1 && Buffer.isBuffer(cardPage1.buffer), '繪圖結果必須包含 Buffer');
    assert(cardPage1.buffer.length > 30000, '生成的探索圖卡 Buffer 應大於 30KB');
    console.log(`   ✅ [${wulingDomain.name}] 第 2 頁繪製成功 (大小: ${cardPage1.buffer.length} bytes)`);

    console.log('✅ 區域探索進度繪圖渲染測試通過！');
}

async function testProfileCanvasRender(dataJson) {
    console.log('\n6. 驗證個人名片 Canvas 繪圖渲染 (profile)...');
    const { _generateProfileImage } = require('../commands/game/profile');
    const detail = dataJson.data.detail;
    const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const mockUser = { uid: '4866844507', serverId: '2', language: 'zh_Hant' };

    for (const lang of ['zh_Hant', 'zh_Hans', 'ja', 'en']) {
        const buf = await _generateProfileImage(detail, mockUser, lang);
        assert(Buffer.isBuffer(buf), `[${lang}] profile 必須回傳 Buffer`);
        assert(buf.length > 50000, `[${lang}] profile 圖卡大小異常 (${buf.length} bytes)`);
        assert(buf.subarray(0, 8).equals(PNG_MAGIC), `[${lang}] 檔頭必須為有效 PNG`);
    }

    // 驗證極端精簡／缺漏欄位邊界資料（無勳章、無展示幹員、無戰爭迴響、無區域）
    const emptyBuf = await _generateProfileImage({
        base: { name: 'TestOperator', level: 1, worldLevel: 0 },
        chars: [],
        domain: [],
    }, { uid: '100001', serverId: '3' }, 'en');
    assert(Buffer.isBuffer(emptyBuf) && emptyBuf.subarray(0, 8).equals(PNG_MAGIC), '缺漏資料邊界渲染必須回傳有效 PNG');

    console.log('✅ 個人名片多語系與邊界繪圖渲染測試通過！');
}

async function run() {
    console.log('=== 開始執行端到端資料與渲染驗證測試 ===\n');
    try {
        const { dataJson, indieJson } = await testDataSnapshots();
        await testOperatorsCanvasRender(dataJson);
        await testCharCanvasRender(dataJson);
        await testMonumentLogic(indieJson);
        await testExploreCanvasRender(dataJson);
        await testProfileCanvasRender(dataJson);

        console.log('\n===========================================');
        console.log('🎉 所有資料與渲染自動化驗證測試全數通過！');
        console.log('===========================================');
    } catch (err) {
        console.error('\n❌ 驗證測試失敗:', err);
        process.exit(1);
    }
}

run();

