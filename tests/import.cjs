const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');

const url = process.env.FORECAST_TEST_URL || 'http://127.0.0.1:8080';
const code = '9-99-00601';
const old = '9-99-00602';
const months = ['Октябрь 2026', 'Ноябрь 2026', 'Декабрь 2026'];
const plan = ['Код', 'Номенклатура', 'Ед. изм.', 'Содержание строки', 'Поставщик', 'Ответственный', ...months];
const rawHeader = ['Код', 'Артикул', 'Номенклатура', '', 'Основной поставщик', 'Общая потребность'];
const card = (key, name, supplier, comment) => Object.assign(Array(21).fill(null), {
  0: key, 2: name, 4: supplier, 20: comment
});
const detail = (moscow, kostroma) => Object.assign(Array(21).fill(null), {11: moscow, 18: kostroma});

async function workbook(page, sheets, bookType) {
  return Buffer.from(await page.evaluate(({sheets, bookType}) => {
    const result = XLSX.utils.book_new();
    for (const [name, rows] of Object.entries(sheets)) {
      XLSX.utils.book_append_sheet(result, XLSX.utils.aoa_to_sheet(rows), name);
    }
    return [...new Uint8Array(XLSX.write(result, {type: 'array', bookType}))];
  }, {sheets, bookType}));
}

async function checkImport(engine) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({serviceWorkers: 'block'});
    if (process.env.FORECAST_TEST_XLSX) {
      await page.route('https://cdn.jsdelivr.net/**', route =>
        route.fulfill({path: process.env.FORECAST_TEST_XLSX, contentType: 'application/javascript'}));
    }
    await page.goto(url);
    const open = name => page.getByRole('button', {name, exact: true}).click();
    async function upload(source, name, buffer, success = true) {
      await open('Импорт');
      await page.locator('#source').selectOption(source);
      await page.locator('input[accept=".xlsx,.xls"]').setInputFiles({name, mimeType: 'application/octet-stream', buffer});
      await page.getByText(success ? /^Рабочая база обновлена/ : /^Импорт не выполнен/).waitFor();
    }

    const forecast = n => [
      plan, [code, '', '', 'План закупок', '', '', n, 6, 8],
      [old, '', '', 'План закупок', '', '', 1, 0, null],
      [code, '', '', 'Потребность', '', '', 0, 0, 10],
      [code, '', '', 'Буфер', '', '', 0, 0, 2]
    ];
    const xls = await workbook(page, {TDSheet: forecast(7)}, 'biff8');
    await upload('Форкаст', 'forecast.xls', xls);
    assert.deepEqual(await page.evaluate('db.groups'), []);
    const rp = await workbook(page, {
      TDSheet: [
        rawHeader, [],
        card(code, 'Позиция (локализация)', 'Ресурс АО', ''), detail(8, -15),
        card(old, 'Предыдущая позиция', 'Интех', 'Переход на ' + code), detail(-4, 1)
      ],
      'Форкаст': forecast(10),
      'Интех в наличии': [[code, 12], [code, 3], [old, 100]],
      'Интех в пути': [[null, 'окт', 'ноя'], [code, 2, 4], [code, 2, 0]]
    }, 'xlsx');
    await upload('РП', 'НОЯБРЬ_test.xlsx', rp);
    assert.deepEqual(await page.evaluate('db.groups[0].old'), [old]);
    assert.deepEqual(await page.evaluate('db.groups[0].city'), [4, -14]);
    assert.deepEqual(await page.evaluate('forecast(db.groups[0])'), [8, 6, 8]);
    assert.deepEqual(await page.evaluate('intech(db.groups[0])'), [15, 8]);
    assert.deepEqual(await page.evaluate('deadline(db.groups[0])'), ['01.12.2026', '06.10.2026']);
    await upload('РП', 'wrong-source.xls', xls, false);
    await upload('Форкаст', 'new-forecast.xlsx', await workbook(page, {'Форкаст': forecast(10)}, 'xlsx'));
    await open('История');
    assert.match(await page.locator('#comparison').innerText(), /Октябрь 2026/);
    await page.reload();
    await page.waitForFunction('db.groups.length === 1 && db.real');
    assert.deepEqual(await page.evaluate('forecast(db.groups[0])'), [11, 6, 8]);
    assert.equal(await page.evaluate('db.history.length'), 1);
    await open('Заказ');
    await page.locator('#pack').fill('1');
    await open('Сохранить');
    await page.locator('#moscow').fill('2');
    await open('Применить распределение');
    assert.equal(await page.evaluate('orders()[0][4]'), 3);
    await open('Импорт');
    const download = page.waitForEvent('download');
    await open('Резервная копия');
    const file = await download;
    const buffer = require('node:fs').readFileSync(await file.path());
    assert.ok(JSON.parse(buffer).sources['РП'].data);
    await open('Заказ');
    await page.locator('#moscow').fill('0');
    await open('Применить распределение');
    await open('Импорт');
    page.once('dialog', dialog => dialog.accept());
    await page.locator('input[accept=".json"]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer});
    await page.waitForFunction('orders()[0][4] === 3');
    await page.reload();
    await page.waitForFunction('db.real && orders()[0][4] === 3');
    console.log(engine.name() + ': import PASS');
  } finally {
    await browser.close();
  }
}

(async () => {
  for (const engine of process.env.FORECAST_TEST_CHROMIUM_ONLY ? [chromium] : [chromium, webkit]) {
    await checkImport(engine);
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
