const sourceNames = ['РП', 'Форкаст', 'Интех в наличии', 'Интех в пути'];
const clean = value => String(value ?? '').trim();
const validCode = value => /^\d{1,2}-\d{2}-\d{5}$/.test(clean(value));
const numeric = value => {
  if (typeof value === 'string' && value.trim()) value = Number(value.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(value) ? value : null;
};
const linkedCodes = (value, own) => [...new Set(
  (clean(value).match(/(?<!\d)\d{1,2}-\d{2}-\d{5}(?!\d)/g) || []).filter(code => code !== own)
)];
const resourceSupplier = value => /^ресурс(?:\s|$)/i.test(clean(value));
const monthPattern = /^(январь|февраль|март|апрель|май|июнь|июль|август|сентябрь|октябрь|ноябрь|декабрь) 20\d{2}$/i;

function heading(sheet, fields) {
  return sheet.rows.slice(0, 5).findIndex(row =>
    fields.every(field => row.some(value => clean(value).toLowerCase() === field)));
}

function parseForecast(sheet) {
  const header = heading(sheet, ['код', 'содержание строки']);
  if (header < 0) return null;
  const labels = sheet.rows[header].map(value => clean(value));
  const codeCol = labels.findIndex(value => value.toLowerCase() === 'код');
  const typeCol = labels.findIndex(value => value.toLowerCase() === 'содержание строки');
  const columns = labels.flatMap((label, index) => monthPattern.test(label) ? [index] : []);
  if (!columns.length) return null;
  const months = columns.map(column => labels[column]);
  if (new Set(months).size !== months.length) throw Error('Форкаст: повторяются заголовки месяцев.');
  const forecast = {}, demand = {}, buffer = {};
  const kinds = new Map([['план закупок', forecast], ['потребность', demand], ['буфер', buffer]]);
  for (const row of sheet.rows.slice(header + 1)) {
    const code = clean(row[codeCol]);
    const target = kinds.get(clean(row[typeCol]).toLowerCase());
    if (!target || !validCode(code)) continue;
    if (Object.hasOwn(target, code)) throw Error('Форкаст: повторяется код ' + code + ' для одного типа строки.');
    target[code] = columns.map(column => numeric(row[column]));
  }
  return Object.keys(forecast).length ? {months, forecast, demand, buffer} : null;
}

function readRp(sheet, formatted) {
  const header = heading(sheet, ['код', 'номенклатура', 'основной поставщик', 'общая потребность']);
  if (header < 0) return [];
  const cards = [];
  const columns = formatted ? [12, 20] : [11, 18];
  for (let i = header + 1; i < sheet.rows.length; i++) {
    const row = sheet.rows[i];
    if (!validCode(row[0])) continue;
    const detail = !formatted && !clean(sheet.rows[i + 1]?.[0]) ? sheet.rows[i + 1] : null;
    const code = clean(row[0]);
    const folded = clean(row[23]).split(/(?:^|;\s*)из:\s*/i);
    cards.push({
      code,
      article: clean(row[1]),
      name: clean(row[2]),
      supplier: clean(row[4]),
      comment: clean(row[formatted ? 22 : 20]),
      old: formatted && folded.length > 1 ? linkedCodes(folded[1], code) : [],
      issue: formatted ? folded[0] : '',
      city: columns.map(column => numeric(detail?.[column] ?? row[column]) ??
        (detail && !clean(detail[column]) && !clean(row[column]) ? 0 : null)),
      stock: formatted ? numeric(row[24]) : null,
      transit: formatted ? row.slice(25, 28).map(numeric) : []
    });
  }
  if (new Set(cards.map(card => card.code)).size !== cards.length) throw Error('РП: повторяются коды позиций.');
  return cards;
}

function resistor(name) {
  const match = name.replaceAll(',', '.').match(/^([а-яА-Я]+)\s+(\d{4})\s+(\d+(?:\.\d+)?)\s+(Om|Ом|kOm|кОм|MOm|МОм|mOm|мОм)(?=\s|$)/u);
  if (match?.[1].toLowerCase() !== 'резистор') return null;
  const multiplier = {kOm: 1e3, кОм: 1e3, MOm: 1e6, МОм: 1e6, mOm: 1e-3, мОм: 1e-3};
  return [match[2], Number(match[3]) * (multiplier[match[4]] || 1),
    Number(name.replaceAll(',', '.').match(/\+\/-([\d.]+)%/)?.[1] || 0)];
}

function foldRp(cards) {
  const byCode = new Map(cards.map(card => [card.code, card]));
  const isNew = card => /локализац/i.test(card.name) || /-\s*[AА][\s"]*$/.test(card.article);
  const links = card => {
    const comment = linkedCodes(card.comment, card.code);
    return comment.length ? comment : linkedCodes(card.name, card.code);
  };
  function resolve(card) {
    const seen = new Set();
    while (!seen.has(card.code)) {
      if (isNew(card)) return {target: card};
      seen.add(card.code);
      const next = links(card);
      if (next.length !== 1) return {issue: next.length ? 'Несколько ссылок' : 'Нет ссылки на Ресурс'};
      card = byCode.get(next[0]);
      if (!card) return {missingCode: next[0], issue: 'Новой карточки нет в выгрузке'};
    }
    return {issue: 'Циклическая связь'};
  }
  const groups = new Map(), checks = [];
  for (const card of cards) {
    let {target, issue, missingCode} = resolve(card);
    if (target && target !== card) {
      const a = resistor(card.name), b = resistor(target.name);
      if (a && b && (a[0] !== b[0] || Math.abs(a[1] - b[1]) > 1e-6 * (a[1] + b[1]))) {
        issue = 'Разный номинал или типоразмер';
        target = null;
      } else if (a?.[2] && b?.[2] > a[2] + 1e-6) {
        checks.push(['Допуск новой карточки хуже', card.code, target.code]);
      }
    }
    if (!target && !resourceSupplier(card.supplier)) {
      if (issue === 'Разный номинал или типоразмер') checks.push([issue, card.code, '']);
      continue;
    }
    if (issue) checks.push([issue, card.code, '']);
    const base = target || card;
    const code = missingCode || base.code;
    if (!groups.has(code)) groups.set(code, {...base, code, city: [0, 0], old: [], issue});
    const group = groups.get(code);
    if (card.code !== code) group.old.push(card.code);
    if (target && !resourceSupplier(card.supplier)) checks.push(['Перенести в Ресурс (1С)', card.code, code]);
    group.city = group.city.map((sum, i) => sum == null || card.city[i] == null ? null : sum + card.city[i]);
  }
  return {groups: [...groups.values()], checks};
}

function parseIntech(sheet, transit) {
  const rows = sheet.rows.filter(row => validCode(row[0]));
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (!rows.length || (transit ? width < 3 : width !== 2)) return null;
  const quantities = {};
  for (const row of rows) {
    const code = clean(row[0]);
    const values = quantities[code] ??= Array(width - 1).fill(0);
    for (let i = 0; i < values.length; i++) values[i] += numeric(row[i + 1]) ?? 0;
  }
  if (!transit) return {quantities: Object.fromEntries(Object.entries(quantities).map(([code, values]) => [code, values[0]]))};
  const header = sheet.rows.slice(0, 5).find(row => !validCode(row[0]) && row.slice(1).some(value => typeof value === 'string' && clean(value)));
  return {quantities, months: Array.from({length: width - 1}, (_, i) => clean(header?.[i + 1]) || String(i + 1))};
}

function normalizeSource(source, record) {
  if (record.data) return record;
  const {sheets, name, date} = record;
  const find = label => sheets.find(sheet => clean(sheet.name).toLowerCase() === label.toLowerCase());
  let data;
  if (source === 'РП') {
    const formatted = find('Ресурс');
    const raw = sheets.find(sheet => heading(sheet, ['код', 'номенклатура', 'основной поставщик', 'общая потребность']) >= 0);
    if (!formatted && !raw) throw Error('РП: требуется выгрузка 1С или лист «Ресурс».');
    const cards = readRp(formatted || raw, Boolean(formatted));
    data = formatted ? {
      groups: cards,
      checks: (find('Проверка')?.rows || []).slice(1).filter(row => clean(row[0])).map(row => [row[0], row[1], row[5]])
    } : foldRp(cards);
    if (!data.groups.length) throw Error('РП: позиции Ресурса не распознаны.');
    data.forecast = sheets.map(parseForecast).find(Boolean);
    const stock = find('Интех в наличии') || find('В наличии');
    const transit = find('Интех в пути') || find('В пути');
    data.stock = stock ? parseIntech(stock, false) : null;
    data.transit = transit ? parseIntech(transit, true) : null;
    if (formatted) {
      data.stock ??= {quantities: Object.fromEntries(cards.map(card => [card.code, card.stock]))};
      data.transit ??= {
        quantities: Object.fromEntries(cards.map(card => [card.code, card.transit])),
        months: formatted.rows[heading(formatted, ['код', 'номенклатура'])].slice(25, 28)
      };
    }
  } else if (source === 'Форкаст') {
    data = sheets.map(parseForecast).find(Boolean);
  } else {
    const transit = source === 'Интех в пути';
    const sheet = find(source) || find(transit ? 'В пути' : 'В наличии') || (sheets.length === 1 ? sheets[0] : null);
    data = sheet && parseIntech(sheet, transit);
  }
  if (!data) throw Error(source + ': структура файла не распознана.');
  return {name, date, data};
}

function assembleSources(records, current) {
  const rp = records['РП']?.data;
  const forecastData = records['Форкаст']?.data || rp?.forecast;
  const stockData = records['Интех в наличии']?.data || rp?.stock;
  const transitData = records['Интех в пути']?.data || rp?.transit;
  return {
    ...current,
    real: true,
    groups: rp?.groups || (current.real ? current.groups : []),
    rp: rp ? Object.fromEntries(rp.groups.map(group => [group.code, group.city])) : current.real ? current.rp : {},
    checks: rp?.checks || [],
    months: forecastData?.months || [],
    forecast: forecastData?.forecast || {},
    demand: forecastData?.demand || {},
    forecastBuffer: forecastData?.buffer || {},
    rpFile: records['РП']?.name || '',
    stock: stockData?.quantities || {},
    transit: transitData?.quantities || {},
    transitMonths: transitData?.months || [],
    hasStock: Boolean(stockData),
    hasTransit: Boolean(transitData)
  };
}

function openSources() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('fm-excel', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('sources');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function updateSources(connection, source, replacement) {
  return new Promise((resolve, reject) => {
    const tx = connection.transaction('sources', 'readwrite');
    const store = tx.objectStore('sources');
    const files = {};
    let candidate, failure, backup;
    let history = db.history || [];
    tx.oncomplete = () => resolve({files, candidate});
    tx.onabort = () => reject(failure || tx.error || Error('Сохранение прервано.'));
    const request = store.getAll();
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      try {
        for (const [i, key] of keys.result.entries()) {
          if (key === 'backup') { backup = request.result[i]; continue; }
          if (key === 'history') {
            history = request.result[i];
            continue;
          }
          if (key === source || !sourceNames.includes(key)) continue;
          const previous = request.result[i];
          try {
            files[key] = normalizeSource(key, previous);
            if (!previous.data) store.put(files[key], key);
          } catch (error) {
            files[key] = {name: previous.name, error: error.message};
          }
        }
        if (source) {
          const index = keys.result.indexOf(source);
          if (index >= 0) {
            try {
              files[source] = normalizeSource(source, request.result[index]);
            } catch {
              // An invalid legacy record has no previous forecast to retain.
            }
          }
          const previous = files['Форкаст']?.data || files['РП']?.data?.forecast;
          files[source] = replacement;
          const next = files['Форкаст']?.data || files['РП']?.data?.forecast;
          if (previous && next && (JSON.stringify(previous.months) !== JSON.stringify(next.months) ||
              JSON.stringify(previous.forecast) !== JSON.stringify(next.forecast))) {
            history = [...history, {date: replacement.date, months: previous.months, forecast: previous.forecast}];
            store.put(history, 'history');
          }
          store.put(replacement, source);
        }
        if (backup) candidate = backup;
        if (Object.values(files).some(file => file.data)) candidate = {...assembleSources(files, db), history};
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
  });
}

let importedSources = {};
let sourceQueue = Promise.resolve();
function integrateSources(source, replacement) {
  const work = sourceQueue.then(async () => {
    const connection = await openSources();
    try {
      const {files, candidate} = await updateSources(connection, source, replacement);
      importedSources = files;
      if (candidate) db = {...candidate, settings: db.settings};
    } finally {
      connection.close();
    }
  });
  sourceQueue = work.catch(() => {});
  return work;
}
