/* Run with Node and Playwright installed. See REPORT.md. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');

const root = path.resolve(__dirname,'..');
const url = pathToFileURL(path.join(root,'prototype','index.html')).href;
const output = path.join(root,'screenshots');
const checks = [];
const captures = new Map();
const viewport = {width:1280,height:760};
const browserErrors = [];
const remoteRequests = [];
let browser, page, context;

const press = (name, root = page) => root.getByRole('button',{name,exact:true}).click();
const has = (title, root = page) => root.getByText(title,{exact:true}).first().waitFor({state:'visible'});
const nav = name => press(name,page.locator('#navigation'));
const bottom = name => press(name,page.locator('#bottom'));
const preset = async name => {
  await nav('Настройки');
  await press('Тестовые состояния');
  await page.getByLabel('Состояние').selectOption({label:name});
  await press('Показать');
};
const check = async (label, run) => {
  await run();
  checks.push(label);
  console.log('PASS ' + label);
};
async function fresh(width = viewport.width, height = viewport.height) {
  if (context) await context.close();
  context = await browser.newContext({viewport:{width,height},offline:true,locale:'ru-RU',reducedMotion:'reduce'});
  page = await context.newPage();
  page.setDefaultTimeout(4500);
  page.on('pageerror',error => browserErrors.push(error.message));
  page.on('console',message => { if (message.type() === 'error') browserErrors.push(message.text()); });
  page.on('request',req => { if (/^https?:/.test(req.url())) remoteRequests.push(req.url()); });
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  await has('MC World Launcher');
  return page;
}
async function picture(name) {
  await page.evaluate(() => document.fonts.ready);
  // Remove hover styling for stable snapshots unless the state explicitly uses hover.
  if (!name.includes('hover')) await page.mouse.move(2,2);
  const size = page.viewportSize();
  await page.screenshot({path:path.join(output,name + '.png'),animations:'disabled'});
  captures.set(name,size);
}
async function visibleOverlay(anchor, above = false) {
  const box = await page.locator('#overlay').boundingBox();
  const {width,height} = page.viewportSize();
  assert.ok(box && box.x >= 7 && box.y >= 7 && box.x+box.width <= width-7 && box.y+box.height <= height-7);
  const a = await anchor.boundingBox();
  if (above) assert.ok(box.y + box.height <= a.y);
  assert.equal(await page.locator('#overlay').evaluate(x=>x.parentElement === document.body),true);
}
async function noOverlap() {
  const boxes = await Promise.all(['.profile','.selector','.play','.tools'].map(x=>page.locator(x).boundingBox()));
  for (let i=1;i<boxes.length;i++) assert.ok(boxes[i-1].x + boxes[i-1].width <= boxes[i].x);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
  assert.equal(await page.locator('.play').evaluate(x=>getComputedStyle(x).whiteSpace),'nowrap');
}
async function runner() {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,headless:true});
  await fs.mkdir(output,{recursive:true});
  await check('01 · file://, браузер без сети, шрифты и постоянные панели',async()=>{
    await fresh();
    assert.equal(await page.locator('#navigation button').count(),5);
    assert.equal(await page.locator('#servers .server-row').count(),4);
    assert.ok(await page.evaluate(()=>document.fonts.check('400 14px Jost','Привет')));
    assert.equal(await page.evaluate(async () => { const img = new Image(); img.src='../assets/hero.png'; await img.decode(); return img.naturalWidth; }),1672);
    await noOverlap();
    await picture('01-home');
  });
  await check('02 · загрузка игроков, открытие поверх обрезаемого контейнера, Esc и пустой список',async()=>{
    const anchor = page.getByRole('button',{name:'Игроки на GGcraftr4r',exact:true});
    await anchor.click();
    await has('Загружаем игроков');
    await picture('02-players-loading');
    await has('Steve');
    await visibleOverlay(anchor);
    await picture('03-players');
    await page.keyboard.press('Escape');
    assert.equal(await anchor.evaluate(el=>document.activeElement===el),true);
    await press('Игроки на egorkadino');
    await has('Игроков нет');
    await picture('04-players-empty');
    await page.keyboard.press('Escape');
  });
  await check('03 · правое меню и наведение строки сервера',async()=>{
    await page.locator('#stage').focus();
    await page.locator('.server-row').first().hover();
    await picture('05-server-hover');
    await press('Действия сервера GGcraftr4r');
    await has('Скопировать адрес');
    await picture('06-server-menu');
    await page.keyboard.press('Escape');
  });
  await check('04 · профиль вверх, проверка никнейма, Google: выход и повторный вход',async()=>{
    await bottom('Профили игроков, phantom');
    await visibleOverlay(page.getByRole('button',{name:'Профили игроков, phantom',exact:true}),true);
    await picture('07-profile-google');
    await press('Изменить локальный ник');
    await page.getByLabel('Игровой ник').fill('x');
    await press('Сохранить',page.locator('dialog'));
    await has('Ник должен содержать 3–16 латинских букв, цифр или подчёркиваний.');
    await picture('08-nickname-error');
    await page.getByLabel('Игровой ник').fill('LocalIvan_7');
    await press('Сохранить',page.locator('dialog'));
    await bottom('Профили игроков, LocalIvan_7');
    assert.match(await page.locator('.selector').innerText(),/Survival/);
    await press('Выйти из аккаунта MC World');
    await press('Выйти',page.locator('dialog'));
    await bottom('Профили игроков, LocalIvan_7');
    await picture('09-profile-local');
    await press('Войти через Google');
    await picture('10-google-dialog');
    await press('Продолжить',page.locator('dialog'));
    await has('Подтверждаем вход');
    await picture('11-google-loading');
    await page.getByRole('button',{name:'Профили игроков, phantom',exact:true}).waitFor();
  });
  await check('05 · сборки, селектор, создание, защита от дубля и редактирование',async()=>{
    await nav('Сборки');
    await picture('12-builds');
    await bottom('Выбрать сборку');
    await picture('13-build-selector');
    await page.keyboard.press('Escape');
    await press('Создать');
    await picture('14-create-build');
    await page.getByLabel('Название',{exact:true}).fill('Survival');
    await press('Создать',page.locator('dialog'));
    await has('Сборка с таким названием уже есть.');
    await page.getByLabel('Название',{exact:true}).fill('Путешествие');
    await press('Forge',page.locator('dialog'));
    await page.getByLabel('Версия Minecraft').selectOption('1.20.1');
    await press('Создать',page.locator('dialog'));
    await has('Путешествие',page.locator('main'));
    await picture('15-build-general');
    await page.getByLabel('Название',{exact:true}).fill('Путешествие с друзьями');
    await press('Сохранить');
    await has('Путешествие с друзьями',page.locator('main'));
  });
  await check('06 · все вкладки, список модов, каталог и установка с фильтром совместимости',async()=>{
    await press('Моды');
    await has('Модов пока нет');
    await press('Добавить мод');
    await has('Create');
    assert.equal(await page.getByText('Sodium',{exact:true}).count(),0);
    await picture('16-catalog');
    await page.getByLabel('Поиск в каталоге').fill('Sodium');
    await has('Ничего не найдено');
    await picture('17-catalog-empty');
    await page.getByLabel('Поиск в каталоге').fill('Create');
    await press('Добавить');
    assert.equal(await page.getByRole('button',{name:'Добавлен',exact:true}).isDisabled(),true);
    await press('К модам сборки');
    await page.getByRole('switch',{name:'Create'}).click();
    assert.equal(await page.getByRole('switch',{name:'Create'}).getAttribute('aria-checked'),'false');
    await picture('18-build-mods');
    await press('Ресурс-паки');
    await picture('19-build-packs');
    await press('Добавить');
    await page.locator('dialog').getByLabel('Название').fill('Мой пак');
    await press('Добавить',page.locator('dialog'));
    await has('Мой пак');
    await press('Шейдеры');
    assert.equal(await page.getByRole('button',{name:'Добавить',exact:true}).isDisabled(),true);
    await picture('20-build-shaders-disabled');
    await press('Миры');
    await press('Добавить');
    await page.locator('dialog').getByLabel('Название').fill('Демо-мир');
    await press('Добавить',page.locator('dialog'));
    await picture('21-build-worlds');
    await press('Датапаки');
    await press('Добавить датапак');
    await page.locator('dialog').getByLabel('Название').fill('Деревни');
    await press('Добавить',page.locator('dialog'));
    await has('Деревни',page.locator('dialog'));
    await picture('22-world-datapacks');
    await page.keyboard.press('Escape');
    await press('Производительность');
    await picture('23-build-performance');
    await page.getByLabel('Память для игры').fill('7');
    await press('Сохранить');
    await has('Память сборки сохранена');
  });
  await check('07 · моды-зависимости, выключение зависимого, смена загрузчика, дублирование и удаление',async()=>{
    await nav('Сборки');
    await press('Редактировать Better Minecraft RPG Adventure');
    await press('Моды');
    await press('Добавить мод');
    await page.getByLabel('Поиск в каталоге').fill('Iris');
    await press('Добавить');
    await has('Установить зависимости?');
    await picture('24-mod-dependency');
    await press('Установить',page.locator('dialog'));
    await press('К модам сборки');
    await page.getByRole('switch',{name:'Sodium'}).click();
    await press('Отключить',page.locator('dialog'));
    assert.equal(await page.getByRole('switch',{name:'Iris Shaders'}).getAttribute('aria-checked'),'false');
    await press('Основное');
    await page.getByLabel('Загрузчик',{exact:true}).selectOption('Vanilla');
    await press('Сохранить');
    await press('Моды');
    await has('Для этого профиля установка обычных модов недоступна.');
    await nav('Сборки');
    await press('Действия сборки Industrial World');
    await press('Дублировать');
    await has('Industrial World (копия)');
    await press('Действия сборки Industrial World (копия)');
    await press('Удалить сборку');
    await press('Удалить',page.locator('dialog'));
    assert.equal(await page.getByText('Industrial World (копия)',{exact:true}).count(),0);
  });
  await check('08 · гардероб, выбор, поворот, клавиатура и локальное состояние',async()=>{
    await nav('Гардероб');
    await picture('25-wardrobe-skins');
    await press('Следопыт');
    assert.equal(await page.getByRole('button',{name:'Следопыт',exact:true}).getAttribute('aria-pressed'),'true');
    assert.match(await page.locator('#bottom .avatar').getAttribute('src'),/ranger/);
    await press('Плащи');
    await press('Закат');
    assert.equal(await page.locator('.figure').evaluate(el=>el.style.getPropertyValue('--rotation')),'154deg');
    await picture('26-wardrobe-capes');
    await page.locator('.model').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('.figure').evaluate(el=>el.style.getPropertyValue('--rotation')),'169deg');
    await press('Увеличить');
    assert.equal(await page.locator('.figure').evaluate(el=>el.style.getPropertyValue('--zoom')),'1.15');
    await bottom('Профили игроков, phantom');
    await press('LocalIvan_7 Локальный профиль');
    await has('Локальный профиль',page.locator('main'));
    await picture('27-wardrobe-local');
    await page.reload();
    await page.getByRole('button',{name:'Профили игроков, LocalIvan_7',exact:true}).waitFor();
  });
  await check('09 · журнал использует ширину серверов, фильтры, скачивание, возврат',async()=>{
    await nav('Сборки');
    const before = await page.locator('main').boundingBox();
    await bottom('Журнал');
    assert.equal(await page.locator('#servers').isVisible(),false);
    assert.ok((await page.locator('main').boundingBox()).width > before.width + 250);
    await picture('28-log');
    await page.getByLabel('Уровень журнала').selectOption('ERROR');
    assert.equal(await page.locator('.log-line').count(),1);
    await picture('29-log-filtered');
    const [download] = await Promise.all([page.waitForEvent('download'),press('Скачать журнал')]);
    assert.equal(download.suggestedFilename(),'mc-world-game.log');
    assert.match(await fs.readFile(await download.path(),'utf8'),/ERROR/);
    await page.getByLabel('Поиск по журналу').fill('неизвестное событие');
    await has('Записей нет');
    await page.getByLabel('Источник журнала').selectOption('launcher');
    await press('Закрыть журнал',page.locator('main'));
    await has('Сборки',page.locator('main'));
    assert.equal(await page.locator('#servers').isVisible(),true);
  });
  await check('10 · настройки, папка, загрузка, запуск и отмена',async()=>{
    await nav('Настройки');
    const checkbox = page.getByRole('checkbox',{name:'Показывать непроверенные версии'});
    assert.ok((await checkbox.boundingBox()).width <= 20);
    await picture('30-settings');
    await checkbox.check();
    await press('Сохранить');
    await nav('Главная');
    await nav('Настройки');
    assert.equal(await checkbox.isChecked(),true);
    await press('Изменить папку');
    await page.getByLabel('Путь',{exact:true}).fill('~/Games/MC World');
    await press('Выбрать');
    assert.equal(await page.getByRole('textbox',{name:'Папка игры',exact:true}).inputValue(),'~/Games/MC World');
    await bottom('Папка игры');
    await has('~/Games/MC World',page.locator('dialog'));
    await page.keyboard.press('Escape');
    await nav('Главная');
    await bottom('Играть');
    await has('Подготовка файлов игры');
    assert.equal(await page.getByRole('button',{name:'Выбрать сборку',exact:true}).isDisabled(),true);
    await picture('31-game-loading');
    await bottom('Отменить');
    await page.waitForTimeout(1170);
    await bottom('Играть');
    await has('Minecraft запущен');
    await picture('32-game-running');
    await bottom('Остановить');
    await has('Игра остановлена');
  });
  await check('11 · сервер: несовместимая версия, выбор сборки, пробуждение и остановка',async()=>{
    await fresh();
    await press('Разбудить enot-poloskunMINECRA');
    await picture('33-server-version');
    await press('Industrial World',page.locator('dialog'));
    await has('Запускается · 1.20.1');
    await picture('34-server-wake');
    await has('Minecraft запущен');
    await bottom('Остановить');
    const row = page.locator('.server-row').filter({hasText:'enot-poloskunMINECRA'});
    await row.hover();
    await press('Действия сервера enot-poloskunMINECRA');
    await press('Остановить сервер');
    await press('Остановить',page.locator('dialog'));
    await has('Останавливается · 1.20.1');
    await has('Спит · 1.20.1',row);
  });
  await check('12 · воспроизводимые пустые, загрузочные и ошибочные состояния',async()=>{
    for (const [label,title,file] of [
      ['Серверы загружаются','Обновляем серверы','35-servers-loading'],
      ['Ошибка списка серверов','Список недоступен','36-servers-error'],
      ['Список серверов пуст','Серверов пока нет','37-servers-empty'],
      ['Ошибка запуска сервера','Ошибка · 1.20.1','38-server-error'],
      ['Каталог загружается','Загружаем каталог','39-catalog-loading'],
      ['Ошибка каталога','Каталог недоступен','40-catalog-error'],
      ['Гардероб загружается','Загружаем гардероб','41-wardrobe-loading'],
      ['Пустой гардероб','Коллекция пуста','42-wardrobe-empty'],
      ['Ошибка гардероба','Гардероб недоступен','43-wardrobe-error'],
      ['Пустой журнал','Записей нет','44-log-empty']
    ]) {
      await preset(label); await has(title); await picture(file);
    }
    await preset('Ошибка списка игроков');
    await press('Игроки на GGcraftr4r');
    await has('Не удалось получить список');
    await picture('45-players-error');
    await press('Повторить',page.locator('#overlay'));
    await has('Steve');
    await page.keyboard.press('Escape');
    await preset('Ошибка запуска игры');
    await bottom('Играть');
    await has('Подготовка прервалась. Проверь журнал или повтори.',page.locator('main'));
    await picture('46-game-error');
    await bottom('Повторить');
    await has('Minecraft запущен');
    await bottom('Остановить');
    await preset('Ошибка входа через Google');
    await bottom('Профили игроков, phantom');
    await press('Выйти из аккаунта MC World');
    await press('Выйти',page.locator('dialog'));
    await bottom('Профили игроков, LocalMiner');
    await press('Войти через Google');
    await press('Продолжить',page.locator('dialog'));
    await has('Вход не завершён. Можно повторить.');
    await picture('47-google-error');
    await press('Повторить',page.locator('dialog'));
    await page.getByRole('button',{name:'Профили игроков, phantom',exact:true}).waitFor();
  });
  await check('13 · 800 × 550 и 640 × 550, фокус клавиатуры, границы popover',async()=>{
    await fresh(800,550);
    await noOverlap();
    await picture('48-home-800');
    const anchor = page.getByRole('button',{name:'Игроки на GGcraftr4r',exact:true});
    await anchor.focus();
    await page.keyboard.press('Enter');
    await has('Alex');
    await visibleOverlay(anchor);
    await picture('49-players-800');
    await page.keyboard.press('Escape');
    assert.equal(await anchor.evaluate(x=>x.matches(':focus-visible')),true);
    await bottom('Профили игроков, phantom');
    await visibleOverlay(page.getByRole('button',{name:'Профили игроков, phantom',exact:true}),true);
    await picture('50-profile-800');
    await page.keyboard.press('Escape');
    await nav('Гардероб');
    await picture('51-wardrobe-800');
    await bottom('Журнал');
    await picture('52-log-800');
    await preset('Длинный список игроков');
    const longAnchor = page.getByRole('button',{name:'Игроки на egorkadino',exact:true});
    await longAnchor.click();
    await has('phantom',page.locator('#overlay'));
    await visibleOverlay(longAnchor,true);
    assert.ok(await page.locator('#overlay').evaluate(x=>x.scrollHeight>x.clientHeight));
    await picture('54-players-scroll-800');
    await has('AmberWolf',page.locator('#overlay'));
    await fresh(640,550);
    await noOverlap();
    await picture('53-home-640');
  });
  await check('14 · пустой список сборок, retry серверов и отмена Google',async()=>{
    await fresh();
    await nav('Сборки');
    for (const name of ['Survival','Vanilla','Industrial World','Better Minecraft RPG Adventure']) {
      await press('Действия сборки ' + name);
      await press('Удалить сборку');
      await press('Удалить',page.locator('dialog'));
    }
    await has('Нет сборок');
    assert.equal(await page.getByRole('button',{name:'Играть',exact:true}).isDisabled(),true);
    await picture('55-builds-empty');
    await preset('Ошибка списка серверов');
    await press('Повторить',page.locator('#servers'));
    await has('Обновляем серверы');
    await has('GGcraftr4r');
    await bottom('Профили игроков, phantom');
    await press('Выйти из аккаунта MC World');
    await press('Выйти',page.locator('dialog'));
    await bottom('Профили игроков, LocalMiner');
    await press('Войти через Google');
    await press('Продолжить',page.locator('dialog'));
    await press('Отменить',page.locator('dialog'));
    await page.waitForTimeout(1000);
    assert.ok(await page.getByRole('button',{name:'Профили игроков, LocalMiner',exact:true}).isVisible());
  });
  await check('15 · контраст и синхронизация CSS с JSON',async()=>{
    const tokens = JSON.parse(await fs.readFile(path.join(root,'tokens.json'),'utf8'));
    const css = await fs.readFile(path.join(root,'prototype','tokens.css'),'utf8');
    for (const [group,values] of Object.entries(tokens)) for (const [id,value] of Object.entries(values)) assert.ok(css.includes('--'+group+'-'+id+': '+value+';'));
    const rgb = color => color.match(/\w\w/g).map(hex => parseInt(hex,16)/255).map(v => v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    const lum = color => rgb(color).reduce((sum,v,i)=>sum + [.2126,.7152,.0722][i]*v,0);
    const contrast = (a,b) => {const l=[lum(tokens.color[a]),lum(tokens.color[b])].sort((a,b)=>a-b);return (l[1]+.05)/(l[0]+.05);};
    for (const [a,b,min] of [['text','workspace',4.5],['secondary','surface',4.5],['primary-ink','primary',4.5],['selected-ink','selected',4.5],['danger','panel',4.5],['warning','log',4.5],['focus','surface',3],['control-border','log',3]]) {
      const measured=contrast(a,b);
      assert.ok(measured>=min,a+'/'+b+' = '+measured);
      console.log(a+'/'+b+' '+measured.toFixed(2)+':1');
    }
    assert.deepEqual(browserErrors,[]);
    assert.deepEqual(remoteRequests,[]);
  });
  const result={browser:await browser.version(),platform:process.platform,node:process.version,mode:'file://, offline',checks,captures:Object.fromEntries(captures),browserErrors,remoteRequests};
  await fs.writeFile(path.join(__dirname,'results.json'),JSON.stringify(result,null,2)+'\n');
  console.log('PASS '+ checks.length +' groups; '+ captures.size +' captures; Chromium '+result.browser);
}
runner().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>browser?.close());
