'use strict';

const D = window.DEMO;
const $ = (selector, root = document) => root.querySelector(selector);
const stage = $('#stage');
const footer = $('#bottom');
const overlay = $('#overlay');
const dialog = $('#dialog');
const storageKey = 'mc-world-launcher-handoff-v1';
const clone = value => JSON.parse(JSON.stringify(value));
const initial = {
  builds: clone(D.builds), selected: 'survival', nick: 'LocalMiner', account: true, profile: 'google',
  cosmetics: {google:{skin:'phantom',cape:'forest'},local:{skin:'miner',cape:'none'}},
  settings: {ram:4, java:'Автоматически (Java 21)', folder:'~/Library/Application Support/MC World Launcher', unverified:false}
};
function loadPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    return saved?.settings && Array.isArray(saved.builds) ? {...initial,...saved} : clone(initial);
  } catch { return clone(initial); }
}
let prefs = loadPreferences();
function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify(prefs)); } catch { /* Optional for file: and private browsing. */ }
}

const S = {
  page:'home', beforeLog:'home', edit:null, tab:'general', contentTarget:null, backToMods:null,
  search:'', modSearch:'', logQuery:'', level:'all', logSource:'game', follow:true,
  wardrobe:'skins', rotation:-24, zoom:1,
  servers:clone(D.servers), logs:clone(D.logs), launcherLogs:[['14:32:03','INFO','Настройки загружены.'],['14:32:05','INFO','Используется демонстрационный список серверов.']],
  serverState:'ready', collectionState:'ready', playersState:'ready', catalogState:'ready', game:'idle', progress:0, demo:'normal',
  launchingServer:null, task:0, overlay:null, dialog:null, toastTimer:null
};

const nav = [['home','house','Главная'],['builds','layers','Сборки'],['wardrobe','shirt','Гардероб'],['catalog','package','Каталог'],['settings','settings','Настройки']];
const tabs = [['general','settings','Основное'],['mods','puzzle','Моды'],['packs','image','Ресурс-паки'],['shaders','sun','Шейдеры'],['worlds','globe','Миры'],['performance','cpu','Производительность']];
const statusCopy = {online:'В сети',sleep:'Спит',starting:'Запускается',stopping:'Останавливается',error:'Ошибка'};
const playerIcons = {phantom:'phantom',Steve:'steve',Alex:'alex',Ranger:'ranger',Enderman:'ember'};
const cosmetics = () => prefs.cosmetics[prefs.profile];
const nickname = () => prefs.profile === 'google' ? 'phantom' : prefs.nick;
const build = id => prefs.builds.find(item => item.id === id);
const activeBuild = () => build(prefs.selected);
const mod = id => D.catalog.find(item => item.id === id);
const targetBuild = () => build(S.contentTarget) || activeBuild();
const isBusy = () => ['prepare','starting','running'].includes(S.game);
const gameLabel = () => ({prepare:'Отменить', starting:'Отменить', running:'Остановить', error:'Повторить'}[S.game] || 'Играть');
const gameMessage = () => ({prepare:'Подготовка файлов игры',starting:'Запуск Minecraft',running:'Minecraft запущен',error:'Подготовка прервалась. Проверь журнал или повтори.'}[S.game] || '');
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const icon = (name, cls = '') => '<svg class="' + cls + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (window.LUCIDE_PATHS[name] || '') + '</svg>';
const pic = (name, cls = 'avatar') => '<img class="' + cls + '" src="../assets/' + esc(name) + '.png" alt="">';
const google = '<img class="google" src="../assets/google.svg" alt="">';
const key = (action, data = '') => action + (data !== '' ? ':' + data : '');
const actionAttr = (action, data = '') => 'data-key="' + esc(key(action,data)) + '" data-action="' + esc(action) + '" data-id="' + esc(data) + '"';
const expanded = (action, data = '') => ' aria-expanded="' + (S.overlay?.key === key(action,data)) + '" aria-controls="overlay"';
const iconButton = (glyph, name, action, data = '', cls = '', attrs = '') =>
  '<button type="button" class="icon ' + cls + '" aria-label="' + esc(name) + '" title="' + esc(name) + '" ' + actionAttr(action,data) + ' ' + attrs + '>' + icon(glyph) + '</button>';
const button = (label, action, data = '', cls = 'secondary', glyph = '', attrs = '') =>
  '<button type="button" class="' + cls + '" ' + actionAttr(action,data) + ' ' + attrs + '>' + (glyph ? icon(glyph) : '') + esc(label) + '</button>';
const option = (glyph, label, action, data = '', attrs = '', cls = '') =>
  '<button type="button" class="option ' + cls + '" ' + actionAttr(action,data) + ' ' + attrs + '>' + icon(glyph) + '<span class="grow">' + esc(label) + '</span></button>';
const tone = (color, glyph) => '<span class="tile" style="--tone:' + color + '">' + icon(glyph) + '</span>';
const buildTile = item => tone(...D.loadInfo[item.loader].slice(0,2));
const choices = (values, selected) => values.map(value => '<option' + (value === selected ? ' selected' : '') + '>' + esc(value) + '</option>').join('');
const field = (label, id, control) => '<div class="field"><label for="' + id + '">' + label + '</label>' + control + '</div>';
const notice = (message, error = false) => '<div class="notice' + (error ? ' error' : '') + '" role="' + (error ? 'alert' : 'status') + '">' + esc(message) + '</div>';
const empty = (glyph, title, copy, extra = '') => '<div class="state" role="status">' + icon(glyph, glyph === 'loader' ? 'spin' : '') + '<strong>' + esc(title) + '</strong><span>' + esc(copy) + '</span>' + extra + '</div>';
const pageHead = (title, copy = '', extra = '', back = '') => '<div class="page-head">' + back + '<div class="grow"><h1 class="truncate" title="' + esc(title) + '">' + esc(title) + '</h1>' + (copy ? '<p class="muted">' + esc(copy) + '</p>' : '') + '</div>' + extra + '</div>';
const getAction = value => $('[data-key="' + CSS.escape(value) + '"]', $('#launcher'));
const compatible = (entry, item) => entry?.loaders.includes(item.loader) && entry.versions.includes(item.version);
const isShaderLoader = item => item.loader === 'OptiFine' || item.mods.some(x => x.id === 'iris' && x.on && compatible(mod('iris'),item));
const time = () => new Date().toLocaleTimeString('ru-RU', {hour12:false});
const contains = (str, query) => str.toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru'));

function notify(message) {
  $('#toast').textContent = message;
  clearTimeout(S.toastTimer);
  S.toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 3500);
}
function log(level, message, source = 'game') {
  const list = source === 'game' ? S.logs : S.launcherLogs;
  list.push([time(),level,message]);
  if (list.length > 2000) list.shift();
}

function renderNav() {
  $('#navigation').innerHTML = nav.map(([name, glyph, label]) => {
    const selected = S.page === name || (name === 'builds' && S.page === 'editor');
    return iconButton(glyph,label,'nav',name,selected ? 'active' : '',selected ? 'aria-current="page"' : '');
  }).join('');
}
function renderServers() {
  const rail = $('#servers');
  rail.hidden = S.page === 'log';
  $('#workspace').classList.toggle('log-mode',rail.hidden);
  if (rail.hidden) { rail.innerHTML = ''; return; }
  let body = S.servers.map(server => {
    const {id,name,status,max,players,version} = server;
    const busy = ['starting','stopping'].includes(status);
    const action = status === 'sleep' ? 'Разбудить ' : status === 'error' ? 'Повторить для ' : 'Играть на ';
    return '<div class="server-row">' + tone(server.tone,server.icon) + '<div class="grow"><strong class="truncate" title="' + esc(name) + '">' + esc(name) + '</strong><span class="sub"><span class="dot ' + status + '"></span>' + statusCopy[status] + ' · ' + version + '</span></div>' +
      button(players.length + '/' + max,'players',id,'count','', 'aria-label="Игроки на ' + esc(name) + '"' + expanded('players',id)) +
      iconButton(busy ? 'loader' : status === 'online' ? 'play' : status === 'error' ? 'refresh' : 'power',action+name,'server',id,'filled' + (busy ? ' pending' : ''),busy || isBusy() ? 'disabled' : '') +
      iconButton('more','Действия сервера ' + name,'server-menu',id,'more',expanded('server-menu',id)) + '</div>';
  }).join('');
  if (S.serverState === 'loading') body = empty('loader','Обновляем серверы','Получаем список и статусы.');
  if (S.serverState === 'empty') body = empty('server','Серверов пока нет','Список появится после публикации серверов.');
  if (S.serverState === 'error') body = empty('wifi','Список недоступен','Проверь подключение и повтори.',button('Повторить','refresh-servers'));
  rail.innerHTML = '<header class="server-head"><h2>Серверы</h2>' + iconButton('refresh','Обновить серверы','refresh-servers','','small',S.serverState === 'loading' ? 'disabled' : '') + '</header><div class="server-list">' + body + '</div>';
}
function renderFooter() {
  const current = activeBuild();
  footer.innerHTML =
    '<button class="profile" type="button" ' + actionAttr('profile') + expanded('profile') + ' aria-label="Профили игроков, ' + esc(nickname()) + '">' +
      pic(cosmetics().skin) + '<span class="grow"><strong class="truncate">' + esc(nickname()) + '</strong><small class="truncate">' + (prefs.profile === 'google' ? 'Аккаунт MC World' : 'Локальный профиль') + '</small></span>' + icon('up') + '</button>' +
    '<div class="launch-bar"><button class="secondary selector" type="button" ' + actionAttr('select-build') + expanded('select-build') + ' aria-label="Выбрать сборку" ' + (isBusy() ? 'disabled' : '') + '>' +
      (current ? buildTile(current) + '<span class="grow"><strong class="truncate">' + esc(current.name) + '</strong><small class="truncate">' + current.loader + ' · ' + current.version + '</small></span>' : '<span class="grow truncate">Выбрать сборку</span>') + icon('up') + '</button>' +
      button(gameLabel(),'play','','primary play',S.game === 'idle' || S.game === 'error' ? 'play' : 'stop',current ? '' : 'disabled') + '</div>' +
    '<div class="tools align">' + iconButton('folder','Папка игры','folder') +
      iconButton('terminal',S.page === 'log' ? 'Закрыть журнал' : 'Журнал','toggle-log','',S.page === 'log' ? 'active' : '', 'aria-pressed="' + (S.page === 'log') + '"') + '</div>' +
    (['prepare','starting'].includes(S.game) ? '<span class="game-line" role="progressbar" aria-label="Подготовка игры" aria-valuenow="' + S.progress + '"><i style="width:' + S.progress + '%"></i></span>' : '');
}
function homePage() {
  return '<section class="home"><div class="home-copy"><h1>MC World Launcher</h1>' +
    (gameMessage() ? '<p role="status"' + (S.game === 'error' ? ' class="danger"' : '') + '>' + esc(gameMessage()) + '</p>' : '') + '</div></section>';
}
function buildRows(compact = false) {
  return prefs.builds.map(item => {
    const active = prefs.selected === item.id;
    return '<div class="row build-row' + (active ? ' active' : '') + '">' +
      '<button class="build-pick" type="button" ' + actionAttr('pick',item.id) + ' aria-pressed="' + active + '" data-game-lock="false" ' + (isBusy() ? 'disabled' : '') + '>' +
      buildTile(item) + '<span class="grow"><strong class="truncate" title="' + esc(item.name) + '">' + esc(item.name) + '</strong><small>' + item.loader + ' · ' + item.version + '</small></span>' +
      (active ? icon('check') : '') + '</button>' +
      iconButton('settings','Редактировать ' + item.name,'edit-build',item.id,'small','data-game-lock="false" ' + (isBusy() ? 'disabled' : '')) +
      (compact ? '' : iconButton('more','Действия сборки ' + item.name,'build-menu',item.id,'small',expanded('build-menu',item.id))) + '</div>';
  }).join('');
}
function buildsPage() {
  return '<section class="page">' + pageHead('Сборки','',button('Создать','create','','primary','plus')) +
    '<div class="panel rows">' + (buildRows() || empty('layers','Нет сборок','Создай первую сборку для запуска игры.',button('Создать сборку','create'))) + '</div></section>';
}
function generalForm(item) {
  return '<form class="stack panel" data-form="build" novalidate>' +
    field('Название','build-name','<input id="build-name" name="name" maxlength="40" value="' + esc(item.name) + '" required>') +
    field('Minecraft','build-version','<select id="build-version" name="version">' + choices(D.versions,item.version) + '</select>') +
    field('Загрузчик','build-loader','<select id="build-loader" name="loader">' + choices(D.loaders,item.loader) + '</select>') +
    (item.loader === 'Vanilla' ? '' : '<div class="field"><span>Версия загрузчика</span><span class="meta">Автоматически</span></div>') +
    '<div class="field"><span>Тип</span><span class="meta">Личная сборка</span></div>' +
    '<p class="field-error danger" role="alert"></p><div class="align form-actions"><button class="primary" type="submit" data-game-lock="false" ' + (isBusy() ? 'disabled' : '') + '>Сохранить</button></div></form>';
}
function filteredModRows(item) {
  return item.mods.filter(x => contains(mod(x.id)?.name || x.id,S.modSearch)).map(x => {
    const entry = mod(x.id);
    const valid = compatible(entry,item);
    return '<div class="row">' + tone(entry?.tone, entry?.icon || 'puzzle') + '<div class="grow"><strong class="truncate">' + esc(entry?.name || x.id) + '</strong><small>' +
      (valid ? (x.on ? 'Включён' : 'Отключён') : 'Несовместим с этой сборкой') + '</small></div><button class="switch" type="button" role="switch" aria-label="' + esc(entry?.name || x.id) + '" aria-checked="' + x.on + '" ' +
      actionAttr('toggle-mod',x.id) + ' ' + ('data-game-lock="' + !valid + '" ' + (!valid || isBusy() ? 'disabled' : '')) + '><i></i></button>' +
      iconButton('trash','Удалить ' + (entry?.name || x.id),'remove-mod',x.id,'small','data-game-lock="false" ' + (isBusy() ? 'disabled' : '')) + '</div>';
  }).join('') || empty('puzzle',S.modSearch ? 'Ничего не найдено' : 'Модов пока нет','Проверь поиск или открой каталог.');
}
function modsEditor(item) {
  const canAdd = !['Vanilla','OptiFine'].includes(item.loader);
  return '<div class="stack">' + (!canAdd ? notice('Для этого профиля установка обычных модов недоступна.') : '') +
    '<div class="align"><input type="search" data-input="mod-search" value="' + esc(S.modSearch) + '" aria-label="Поиск модов" placeholder="Поиск модов">' + button('Добавить мод','catalog-from-build','','secondary','plus','data-game-lock="' + !canAdd + '" ' + (canAdd && !isBusy() ? '' : 'disabled')) + '</div>' +
    '<div class="panel rows" id="mod-results">' + filteredModRows(item) + '</div></div>';
}
function otherEditor(item, tab) {
  if (tab === 'performance') return '<form class="panel stack" data-form="ram">' +
    field('Память для игры','build-ram','<div><input id="build-ram" name="ram" type="range" min="2" max="12" value="' + item.ram + '"><output for="build-ram">' + item.ram + ' ГБ</output></div>') +
    '<p class="meta">Для этой сборки можно задать свой лимит. Память по умолчанию меняется в настройках.</p><div class="align form-actions"><button class="primary" type="submit" data-game-lock="false" ' + (isBusy() ? 'disabled' : '') + '>Сохранить</button></div></form>';
  const entries = item[tab];
  const title = {packs:'Ресурс-паки',shaders:'Шейдеры',worlds:'Миры'}[tab];
  const allowed = tab !== 'shaders' || isShaderLoader(item);
  return '<div class="stack">' + (allowed ? '' : notice('Для шейдеров включи совместимый Iris или используй профиль OptiFine.')) +
    '<div class="align"><h2 class="grow">' + title + '</h2>' + button('Добавить','import-content',tab,'secondary','plus','data-game-lock="' + !allowed + '" ' + (allowed && !isBusy() ? '' : 'disabled')) + '</div>' +
    '<div class="panel rows">' + (entries.map((entry,index) => {
      const isWorld = tab === 'worlds';
      const name = isWorld ? entry.name : entry;
      return '<div class="row">' + tone('#aecca0',isWorld ? 'globe' : tab === 'packs' ? 'image' : 'sun') +
        '<div class="grow"><strong class="truncate" title="' + esc(name) + '">' + esc(name) + '</strong>' +
        (isWorld ? '<small>Датапаки: ' + entry.packs.length + '</small>' : '') + '</div>' +
        (isWorld ? button('Датапаки','world',index) : '') +
        iconButton('trash','Удалить ' + name,'remove-content',tab + '/' + index,'small','data-game-lock="false" ' + (isBusy() ? 'disabled' : '')) + '</div>';
    }).join('') || empty('archive','Список пуст','Добавь содержимое для этой сборки.')) + '</div></div>';
}
function editorPage() {
  const item = build(S.edit);
  if (!item) return buildsPage();
  const content = S.tab === 'general' ? generalForm(item) : S.tab === 'mods' ? modsEditor(item) : otherEditor(item,S.tab);
  return '<section class="page">' + pageHead(item.name,item.loader + ' · Minecraft ' + item.version,'',iconButton('back','К списку сборок','nav','builds','filled')) +
    '<div class="tabs" role="group" aria-label="Разделы редактора">' + tabs.map(([name,glyph,title]) => button(title,'edit-tab',name,S.tab === name ? 'active' : '',glyph,'aria-pressed="' + (S.tab === name) + '"')).join('') +
    '</div>' + content + '</section>';
}
function catalogResults() {
  const item = targetBuild();
  if (S.catalogState === 'loading') return empty('loader','Загружаем каталог','Проверяем совместимость.');
  if (S.catalogState === 'error') return empty('wifi','Каталог недоступен','Повтори загрузку или вернись к установленным модам.',button('Повторить','retry-catalog'));
  if (!item) return empty('box','Выбери сборку','Создай сборку, чтобы добавить моды.',button('Создать сборку','create'));
  if (['Vanilla','OptiFine'].includes(item.loader)) return empty('puzzle','Моды недоступны','Выбери сборку с загрузчиком модов.');
  const entries = D.catalog.filter(entry => compatible(entry,item) && contains(entry.name + ' ' + entry.author + ' ' + entry.desc,S.search));
  return entries.map(entry => {
    const added = item.mods.some(x => x.id === entry.id);
    return '<div class="row">' + tone(entry.tone,entry.icon) + '<div class="grow stack"><strong>' + esc(entry.name) + '</strong><small>' + esc(entry.desc) + '</small></div>' +
      button(added ? 'Добавлен' : 'Добавить','install-mod',entry.id,'secondary',added ? 'check' : 'plus','data-game-lock="' + added + '" ' + (added || isBusy() ? 'disabled' : '')) + '</div>';
  }).join('') || empty('search','Ничего не найдено','Измени запрос или выбери другую сборку.');
}
function catalogPage() {
  const item = targetBuild();
  return '<section class="page stack">' + pageHead('Каталог',item ? 'Совместимые моды · ' + item.loader + ' ' + item.version : '', '', S.backToMods ? iconButton('back','К модам сборки','back-mods','','filled') : '') +
    '<div class="align catalog-search"><input type="search" data-input="catalog-search" aria-label="Поиск в каталоге" placeholder="Найти мод" value="' + esc(S.search) + '">' +
    '<select data-input="catalog-target" aria-label="Сборка для установки">' + prefs.builds.map(x => '<option value="' + esc(x.id) + '"' + (x.id === item?.id ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + '</select></div>' +
    '<div class="panel rows catalog-list" id="catalog-results">' + catalogResults() + '</div></section>';
}
function cube(cls, x, y, w, h, d, color, extra = '') {
  return '<span class="cube ' + cls + '" style="--x:' + x + 'px;--y:' + y + 'px;--w:' + w + 'px;--h:' + h + 'px;--d:' + d + 'px;--cloth:' + color + ';' + extra + '">' +
    ['front','rear','right','left','cap'].map(face => '<i class="face ' + face + '"></i>').join('') + '</span>';
}
function mannequin() {
  const [id,,shirt,skin] = D.skins.find(item => item[0] === cosmetics().skin) || D.skins[0];
  return '<div class="model" tabindex="0" aria-label="Модель персонажа. Стрелки влево и вправо вращают" aria-describedby="model-hint"><div class="model-shadow"></div><div class="figure" style="--rotation:' + S.rotation + 'deg;--zoom:' + S.zoom + '" aria-hidden="true">' +
    cube('head',27,0,58,58,52,'#584a43','--front:url(../assets/' + id + '.png)') +
    cube('body',29,58,54,76,31,shirt) +
    cube('arm',5,58,23,76,24,shirt,'--skin:' + skin) + cube('arm',84,58,23,76,24,shirt,'--skin:' + skin) +
    cube('leg',29,134,26,74,28,'#4e5357') + cube('leg',57,134,26,74,28,'#555b60') +
    (cosmetics().cape === 'none' ? '' : cube('cape',29,59,54,90,4,'#52634a','--cape:url(../assets/' + cosmetics().cape + '.png)')) +
    '</div></div>';
}
function wardrobeChoices() {
  if (S.collectionState === 'loading') return empty('loader','Загружаем гардероб','Получаем коллекцию.');
  if (S.collectionState === 'error') return empty('wifi','Гардероб недоступен','Текущий образ сохранён.',button('Повторить','retry-wardrobe'));
  if (S.collectionState === 'empty') return empty('shirt','Коллекция пуста','Текущий образ остаётся на модели.');
  if (prefs.profile === 'local') return empty('user','Локальный профиль','Войди через Google, чтобы открыть коллекцию MC World.',button(prefs.account ? 'К аккаунту MC World' : 'Войти через Google',prefs.account ? 'pick-profile' : 'sign-in','google'));
  const isCape = S.wardrobe === 'capes';
  const items = isCape ? [['none','Без плаща'],...D.capes] : D.skins;
  return '<div class="swatches">' + items.map(([id,name]) => {
    const active = (isCape ? cosmetics().cape : cosmetics().skin) === id;
    return '<button class="swatch' + (isCape ? ' cape' : '') + (active ? ' active' : '') + '" type="button" ' +
      actionAttr('cosmetic',id) + ' aria-pressed="' + active + '">' +
      (active ? icon('check','tick') : '') + (id === 'none' ? icon('shirt') : pic(id)) + '<span class="truncate">' + esc(name) + '</span></button>';
  }).join('') + '</div>';
}
function wardrobePage() {
  return '<section class="page">' + pageHead('Гардероб') + '<div class="wardrobe-grid"><div class="panel model-panel"><div class="align">' + pic(cosmetics().skin) +
    '<strong class="truncate">' + esc(nickname()) + '</strong></div>' + mannequin() +
    '<div class="align model-tools">' + iconButton('rotate','Повернуть модель','rotate','','small') + iconButton('zoomOut','Уменьшить','zoom','out','small',S.zoom <= .75 ? 'disabled' : '') + iconButton('zoomIn','Увеличить','zoom','in','small',S.zoom >= 1.2 ? 'disabled' : '') +
    '</div><p class="meta" id="model-hint" style="text-align:center">Поверни модель мышью или стрелками</p></div><div>' +
    '<div class="wardrobe-tabs" role="group" aria-label="Разделы гардероба">' +
    button('Скины','wardrobe-tab','skins',S.wardrobe === 'skins' ? 'active' : 'secondary','shirt','aria-pressed="' + (S.wardrobe === 'skins') + '"') +
    button('Плащи','wardrobe-tab','capes',S.wardrobe === 'capes' ? 'active' : 'secondary','layers','aria-pressed="' + (S.wardrobe === 'capes') + '"') + '</div>' + wardrobeChoices() + '</div></div></section>';
}
function settingsPage() {
  const {ram,java,folder,unverified} = prefs.settings;
  return '<section class="page stack">' + pageHead('Настройки') + '<form class="stack panel" data-form="settings">' +
    field('Память по умолчанию','default-ram','<div><input id="default-ram" name="ram" type="range" min="2" max="12" value="' + ram + '"><output for="default-ram">' + ram + ' ГБ</output></div>') +
    field('Java','global-java','<select id="global-java" name="java">' + choices(['Автоматически (Java 21)','Java 21 (arm64)','Java 17 (arm64)'],java) + '</select>') +
    field('Папка игры','game-folder','<div class="align"><input id="game-folder" value="' + esc(folder) + '" readonly>' + iconButton('folder','Изменить папку','change-folder','','small filled') + '</div>') +
    '<label class="align"><input type="checkbox" name="unverified" ' + (unverified ? 'checked' : '') + '> Показывать непроверенные версии</label>' +
    '<div class="align form-actions"><button type="submit" class="primary">Сохранить</button></div></form>' +
    '<div class="panel stack"><h2>Диагностика</h2><div class="align wrap">' + button('Журнал','toggle-log','','secondary','terminal') + button('Скачать отчёт','download-diagnostics','','secondary','download') +
    button('Тестовые состояния','demo','','secondary','info') + '</div></div></section>';
}
function filteredLogs() {
  const lines = S.logSource === 'game' ? S.logs : S.launcherLogs;
  return lines.filter(([stamp,level,message]) => (S.level === 'all' || level === S.level) && contains(stamp + ' ' + level + ' ' + message,S.logQuery));
}
function logMarkup() {
  return filteredLogs().map(([stamp,level,message]) => '<div class="log-line"><time>' + esc(stamp) + '</time><b class="' + esc(level) + '">' + esc(level) + '</b><span>' + esc(message) + '</span></div>').join('') ||
    empty('terminal','Записей нет','Измени фильтры или запусти игру.');
}
function logPage() {
  return '<section class="page log-page">' + pageHead('Журнал', 'Игра и лаунчер',iconButton('close','Закрыть журнал','close-log','','filled')) +
    '<div class="log-toolbar"><select aria-label="Источник журнала" data-input="log-source"><option value="game"' + (S.logSource === 'game' ? ' selected' : '') + '>Игра</option><option value="launcher"' + (S.logSource === 'launcher' ? ' selected' : '') + '>Лаунчер</option></select>' +
    '<select aria-label="Уровень журнала" data-input="log-level"><option value="all">Все уровни</option>' + choices(['INFO','WARN','ERROR'],S.level) +
    '</select><input type="search" data-input="log-search" aria-label="Поиск по журналу" placeholder="Поиск по журналу" value="' + esc(S.logQuery) + '">' +
    iconButton('pin','Следить за новыми записями','follow-log','',S.follow ? 'active' : 'filled','aria-pressed="' + S.follow + '"') +
    iconButton('copy','Копировать записи','copy-log','','filled') + iconButton('download','Скачать журнал','download-log','','filled') +
    '</div><div class="log-lines" id="log-lines" tabindex="0" role="region" aria-label="Записи журнала">' + logMarkup() + '</div></section>';
}

const pages = {home:homePage,builds:buildsPage,editor:editorPage,catalog:catalogPage,wardrobe:wardrobePage,settings:settingsPage,log:logPage};
function render({ pageChanged = false } = {}) {
  const currentFocus = document.activeElement;
  const action = currentFocus?.dataset.key;
  const oldScroll = stage.scrollTop;
  const logScroll = $('#log-lines')?.scrollTop || 0;
  renderNav();
  renderServers();
  renderFooter();
  stage.innerHTML = pages[S.page]();
  stage.scrollTop = pageChanged ? 0 : oldScroll;
  if (S.page === 'log') $('#log-lines').scrollTop = S.follow ? $('#log-lines').scrollHeight : logScroll;
  if (S.overlay) renderOverlay(false);
  if (!dialog.open && !S.overlay) {
    if (pageChanged) stage.focus({preventScroll:true});
    else if (action) getAction(action)?.focus({preventScroll:true});
  }
}
function refreshChrome(gameChange = false) {
  if (gameChange && ['home','log'].includes(S.page)) { render(); return; }
  const action = document.activeElement?.dataset.key;
  renderServers();
  renderFooter();
  if (gameChange) {
    for (const element of stage.querySelectorAll('[data-game-lock]')) element.disabled = isBusy() || element.dataset.gameLock === 'true';
  }
  if (S.overlay) renderOverlay(false);
  if (!S.overlay && !dialog.open && action && document.activeElement === document.body) getAction(action)?.focus({preventScroll:true});
}
function go(page) {
  closeOverlay(false);
  $('#toast').textContent = '';
  S.page = page;
  render({pageChanged:true});
}
function serveLabel(server) { return server?.name || 'Сервер'; }
function overlayContents(kind, id) {
  if (kind === 'profile') {
    const profileRow = (profile, title, detail, asset) => {
      const current = prefs.profile === profile;
      return '<button class="option ' + (current ? 'active' : '') + '" type="button" ' + actionAttr('pick-profile',profile) +
        ' aria-pressed="' + current + '">' + pic(asset) + '<span class="grow"><strong class="truncate">' + esc(title) + '</strong><small>' + esc(detail) + '</small></span>' + (current ? icon('check') : '') + '</button>';
    };
    return (prefs.account ? profileRow('google','phantom','Иван · аккаунт MC World',prefs.cosmetics.google.skin) : '') +
      profileRow('local',prefs.nick,'Локальный профиль',prefs.cosmetics.local.skin) + '<hr>' +
      option('edit','Изменить локальный ник','nickname') +
      (prefs.account ? option('logout','Выйти из аккаунта MC World','sign-out') : '<button type="button" class="option" ' + actionAttr('sign-in') + '>' + google + '<span class="grow">Войти через Google</span></button>');
  }
  if (kind === 'select-build') return '<div class="overlay-head"><h2>Выбрать сборку</h2></div>' + (buildRows(true) || '<p class="meta">Нет сборок</p>') + '<hr>' + option('plus','Создать сборку','create');
  const server = S.servers.find(item => item.id === id);
  if (kind === 'players') {
    return '<div class="overlay-head"><h3 class="truncate" title="' + esc(serveLabel(server)) + '">' + esc(serveLabel(server)) + '</h3><span class="meta">Игроки в сети</span></div>' +
      (S.playersState === 'loading' ? empty('loader','Загружаем игроков','') :
       S.playersState === 'error' ? empty('wifi','Не удалось получить список','',button('Повторить','retry-players',id)) :
       server?.players.length ? server.players.map(name => '<div class="player align">' + pic(playerIcons[name] || 'local') + '<span class="truncate">' + esc(name) + '</span></div>').join('') :
       empty('users','Игроков нет',''));
  }
  if (kind === 'server-menu' && server) return '<div class="overlay-head"><h3 class="truncate">' + esc(server.name) + '</h3><small>' + server.address + '</small></div>' +
    option('copy','Скопировать адрес','copy-server',id) + option('users','Игроки в сети','show-players',id) +
    (server.status === 'online' ? option('power','Остановить сервер','stop-server',id) : '');
  if (kind === 'build-menu' && build(id)) return option('settings','Редактировать','edit-build',id,isBusy() ? 'disabled' : '') +
    option('copy','Дублировать','duplicate',id,isBusy() ? 'disabled' : '') +
    option('trash','Удалить сборку','remove-build',id,isBusy() ? 'disabled' : '','danger');
  return '';
}
function positionOverlay() {
  if (!S.overlay) return;
  const anchor = getAction(S.overlay.key);
  if (!anchor || !anchor.getClientRects().length) { closeOverlay(false); return; }
  const rect = anchor.getBoundingClientRect();
  const gap = 7, safe = 8;
  const fromBottom = ['profile','select-build'].includes(S.overlay.kind);
  const height = overlay.scrollHeight + 2;
  const above = Math.max(0,rect.top - gap - safe);
  const below = Math.max(0,window.innerHeight - rect.bottom - gap - safe);
  const putAbove = fromBottom || (below < height && above > below);
  overlay.style.maxHeight = Math.max(40,putAbove ? above : below) + 'px';
  const x = S.overlay.kind === 'profile' ? rect.left : rect.right - overlay.offsetWidth;
  overlay.style.left = Math.max(safe, Math.min(x,window.innerWidth - overlay.offsetWidth - safe)) + 'px';
  overlay.style.top = Math.max(safe,putAbove ? rect.top - gap - overlay.offsetHeight : rect.bottom + gap) + 'px';
}
function renderOverlay(focus = true) {
  const oldFocus = document.activeElement?.dataset.key;
  overlay.innerHTML = overlayContents(S.overlay.kind,S.overlay.id);
  overlay.hidden = false;
  positionOverlay();
  if (focus && S.overlay) (overlay.querySelector('button:not(:disabled)') || overlay).focus({preventScroll:true});
  else if (oldFocus) $('[data-key="' + CSS.escape(oldFocus) + '"]',overlay)?.focus({preventScroll:true});
}
function openOverlay(kind,id = '') {
  const anchor = key(kind,id);
  if (S.overlay?.key === anchor) { closeOverlay(); return; }
  closeOverlay(false);
  S.overlay = {kind,id,key:anchor};
  overlay.tabIndex = -1;
  overlay.setAttribute('role','region');
  overlay.setAttribute('aria-label',({profile:'Профили игроков','select-build':'Список сборок',players:'Список игроков','server-menu':'Действия сервера','build-menu':'Действия сборки'})[kind]);
  getAction(anchor)?.setAttribute('aria-expanded','true');
  renderOverlay();
}
function closeOverlay(focus = true) {
  if (!S.overlay) return;
  const anchor = getAction(S.overlay.key);
  S.overlay = null;
  overlay.hidden = true;
  overlay.replaceChildren();
  anchor?.setAttribute('aria-expanded','false');
  if (focus) anchor?.focus({preventScroll:true});
}
function startPlayers(id, retry = false) {
  if (S.overlay?.key === key('players',id) && !retry) { closeOverlay(); return; }
  const blocked = S.demo === 'players-error' && !retry;
  S.playersState = 'loading';
  if (!retry) openOverlay('players',id);
  else renderOverlay(false);
  const request = S.overlay;
  setTimeout(() => {
    if (!request || S.overlay !== request) return;
    S.playersState = blocked ? 'error' : 'ready';
    renderOverlay(document.activeElement === overlay || overlay.contains(document.activeElement));
    if (retry && S.demo === 'players-error') S.demo = 'normal';
  },430);
}
function showDialog(kind, options = {}) {
  const anchorKey = S.overlay?.key || document.activeElement?.dataset.key || '';
  closeOverlay(false);
  S.dialog = {kind,anchorKey,...options};
  updateDialog();
  dialog.showModal();
  (dialog.querySelector('[autofocus]') || dialog.querySelector('button'))?.focus();
}
function updateDialog() {
  const {kind,title,body = '',confirm = 'Подтвердить'} = S.dialog;
  let content = body;
  if (kind === 'create') {
    const value = S.dialog.loader || 'Fabric';
    content = '<form class="stack" data-form="create" novalidate><label class="caption" for="new-name">Название</label><input id="new-name" name="name" maxlength="40" placeholder="Например, Survival с друзьями" autofocus required>' +
      field('Версия Minecraft','new-version','<select id="new-version" name="version">' + choices(D.versions,'1.21.1') + '</select>') +
      '<fieldset style="border:0;padding:0;margin:0"><legend>Загрузчик</legend><div class="loader-grid">' + D.loaders.map(x =>
        '<button type="button" class="secondary' + (x === value ? ' active' : '') + '" ' + actionAttr('new-loader',x) + ' aria-pressed="' + (x === value) + '" title="' + D.loadInfo[x][2] + '">' + tone(...D.loadInfo[x].slice(0,2)) + x + '</button>').join('') + '</div></fieldset>' + dialogFormEnd('Создать') + '</form>';
  } else if (kind === 'nickname') {
    content = '<form class="stack" data-form="nickname" novalidate><label for="nick">Игровой ник</label><input id="nick" name="nick" value="' +
      esc(prefs.nick) + '" maxlength="16" spellcheck="false" autofocus><small>3–16 символов: латинские буквы, цифры и подчёркивание.</small>' + dialogFormEnd('Сохранить') + '</form>';
  } else if (kind === 'google') {
    content = '<div class="stack">' + notice('Демонстрационный вход. Браузер и сервис Google не открываются.') +
      (S.dialog.busy ? empty('loader','Подтверждаем вход','',button('Отменить','cancel-dialog')) :
        (S.dialog.failed ? notice('Вход не завершён. Можно повторить.',true) : '') +
        '<div class="align form-actions">' + button('Отмена','cancel-dialog') + '<button class="primary" type="button" ' + actionAttr('connect-google') + '>' + google + ' ' + (S.dialog.failed ? 'Повторить' : 'Продолжить') + '</button></div>') + '</div>';
  } else if (kind === 'folder-choice' || kind === 'import') {
    const folder = kind === 'folder-choice';
    content = '<form class="stack" data-form="' + kind + '" novalidate><label for="import-name">' + (folder ? 'Путь' : 'Название') + '</label><input id="import-name" name="name" maxlength="' + (folder ? '240' : '60') + '" placeholder="' +
      (folder ? '~/Games/MC World' : 'Например, Мой пак') + '" autofocus><small>' +
      (folder ? 'Демонстрационный путь хранится в браузере.' : 'Запись добавится в прототип. Файлы игры не меняются.') + '</small>' + dialogFormEnd(folder ? 'Выбрать' : 'Добавить') + '</form>';
  } else if (kind === 'confirm') {
    content = '<div class="stack"><p>' + esc(body) + '</p><div class="align form-actions">' + button('Отмена','cancel-dialog') + button(confirm,'confirm-dialog','','primary') + '</div></div>';
  }
  dialog.innerHTML = '<header class="dialog-head align"><h2 class="grow" id="dialog-title">' + esc(title) + '</h2>' + iconButton('close','Закрыть окно','cancel-dialog','','small') + '</header>' + content;
}
function dialogFormEnd(label) {
  return '<p class="field-error danger" role="alert"></p><div class="align form-actions">' + button('Отмена','cancel-dialog') + '<button type="submit" class="primary">' + label + '</button></div>';
}
function cancelDialog() {
  const anchorKey = S.dialog?.anchorKey;
  S.dialog = null;
  dialog.close();
  dialog.replaceChildren();

  (getAction(anchorKey) || stage).focus({preventScroll:true});
}
const presets = {
  normal:'Обычное состояние', 'servers-loading':'Серверы загружаются', 'servers-error':'Ошибка списка серверов',
  'servers-empty':'Список серверов пуст', 'server-error':'Ошибка запуска сервера', 'players-error':'Ошибка списка игроков', 'players-many':'Длинный список игроков',
  'google-error':'Ошибка входа через Google', 'catalog-error':'Ошибка каталога', 'catalog-loading':'Каталог загружается',
  'wardrobe-empty':'Пустой гардероб', 'wardrobe-error':'Ошибка гардероба', 'wardrobe-loading':'Гардероб загружается',
  'game-error':'Ошибка запуска игры', 'log-empty':'Пустой журнал'
};
function showDemo() {
  const options = Object.entries(presets).map(([id,label]) => '<option value="' + id + '"' + (S.demo === id ? ' selected' : '') + '>' + label + '</option>').join('');
  showDialog('custom',{title:'Тестовые состояния',body:'<form data-form="demo" class="stack"><label for="preset">Состояние</label><select id="preset" name="preset" autofocus>' + options + '</select><p class="meta">Изменения применяются к демонстрационным данным.</p>' + dialogFormEnd('Показать') + '</form><hr>' + button('Сбросить демонстрацию','reset-demo')});
}
function preset(name) {
  ++S.task;
  S.demo = name;
  S.game = 'idle';
  S.launchingServer = null;
  S.progress = 0;
  S.serverState = name.startsWith('servers-') ? name.slice(8) : 'ready';
  S.servers = clone(D.servers);
  if (name === 'server-error') S.servers[1].status = 'error';
  if (name === 'players-many') {
    Object.assign(S.servers[3],{status:'online',players:['phantom','Steve','Alex','Ranger','Enderman','MossFox','LakeScout','SkyBuilder','RiverMiner','RedstoneOwl','SilverBee','FrostVale','CedarTrail','CloudCrafter','OakPilot','CaveKeeper','Cobalt','AmberWolf']});
  }
  S.catalogState = name.startsWith('catalog-') ? name.slice(8) : 'ready';
  S.collectionState = name.startsWith('wardrobe-') ? name.slice(9) : 'ready';
  S.logs = name === 'log-empty' ? [] : clone(D.logs);
  S.logQuery = '';
  S.logSource = 'game';
  S.level = 'all';
  if (name.startsWith('catalog-')) go('catalog');
  else if (name.startsWith('wardrobe-')) go('wardrobe');
  else if (name === 'log-empty') { S.beforeLog = 'home'; go('log'); }
  else go('home');
}
function refreshServers() {
  S.serverState = 'loading';
  refreshChrome();
  setTimeout(() => {
    if (S.serverState !== 'loading') return;
    S.serverState = 'ready';
    refreshChrome();
  },650);
}
function retryCollection(name) {
  const property = name === 'catalog' ? 'catalogState' : 'collectionState';
  S[property] = 'loading';
  render();
  setTimeout(() => {
    if (S[property] !== 'loading') return;
    S[property] = 'ready';
    render();
  },620);
}
function closeLog() { go(S.beforeLog); getAction('toggle-log')?.focus(); }
function toggleLog() {
  if (S.page === 'log') { closeLog(); return; }
  S.beforeLog = S.page;
  go('log');
}
function availableServerBuilds(server) { return prefs.builds.filter(item => item.version === server.version); }
function askServerBuild(server) {
  const items = availableServerBuilds(server);
  showDialog('custom',{title:'Сборка для ' + server.name,body:'<div class="stack"><p>Для сервера нужен Minecraft ' + server.version + '.</p>' +
    items.map(item => button(item.name,'play-compatible',server.id + '/' + item.id,'secondary','play')).join('') +
    (items.length ? '' : button('Создать сборку','create-from-server',server.id,'primary','plus')) + '</div>'});
}
function playServer(id, forceBuild = false) {
  const server = S.servers.find(x => x.id === id);
  if (!server || isBusy() || ['starting','stopping'].includes(server.status)) return;
  if (!forceBuild && activeBuild()?.version !== server.version) { askServerBuild(server); return; }
  beginGame(server);
}
function beginGame(server = null) {
  const item = activeBuild();
  if (!item || isBusy()) return;
  const task = ++S.task;
  S.launchingServer = server;
  S.game = 'prepare';
  S.progress = 15;
  if (server && server.status !== 'online') server.status = 'starting';
  log('INFO','Подготавливаем ' + item.name + (server ? ' для ' + server.name : '') + '…');
  refreshChrome(true);
  setTimeout(() => {
    if (task !== S.task) return;
    S.progress = 56;
    refreshChrome(true);
  },480);
  setTimeout(() => {
    if (task !== S.task) return;
    if (S.demo === 'game-error' || S.demo === 'server-error' && server) {
      S.demo = 'normal';
      S.game = 'error';
      if (server) server.status = 'error';
      log('ERROR','Не удалось подтвердить готовность к запуску.');
      if (S.page !== 'home') notify(gameMessage());
      refreshChrome(true);
      return;
    }
    if (server) server.status = 'online';
    S.progress = 90;
    S.game = 'starting';
    log('INFO','Файлы проверены. Запускаем клиент Minecraft.');
    refreshChrome(true);
  },1050);
  setTimeout(() => {
    if (task !== S.task || S.game !== 'starting') return;
    S.progress = 100;
    S.game = 'running';
    log('INFO',server ? 'Игровая сессия открыта: ' + server.name + '.' : 'Игровая сессия открыта.');
    if (S.page !== 'home') notify('Minecraft запущен в демонстрации.');
    refreshChrome(true);
  },1680);
}
function primaryAction() {
  if (isBusy()) {
    ++S.task;
    const wasRunning = S.game === 'running';
    if (S.launchingServer?.status === 'starting') S.launchingServer.status = 'sleep';
    S.launchingServer = null;
    S.game = 'idle';
    S.progress = 0;
    log('INFO',wasRunning ? 'Клиент остановлен.' : 'Запуск отменён.');
    notify(wasRunning ? 'Игра остановлена' : 'Запуск отменён');
    refreshChrome(true);
    return;
  }
  beginGame(S.game === 'error' ? S.launchingServer : null);
}
function stopServer(id) {
  const server = S.servers.find(x => x.id === id);
  if (server?.status !== 'online') return;
  server.status = 'stopping';
  refreshChrome(true);
  setTimeout(() => {
    server.status = 'sleep';
    refreshChrome(true);
    notify('Сервер остановлен в демонстрации');
  },730);
}
function logText() { return filteredLogs().map(line => line.join('  ')).join('\n'); }
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url),2000);
}
async function copyText(text) {
  if (!text) { notify('Нет записей для копирования'); return; }
  try {
    await navigator.clipboard.writeText(text);
    notify('Скопировано');
  } catch {
    const textarea = document.createElement('textarea');
    textarea.setAttribute('readonly','');
    textarea.style.cssText = 'position:fixed;left:-10000px;top:0';
    textarea.value = text;
    document.body.append(textarea);
    const previous = document.activeElement;
    textarea.select();
    const copied = document.execCommand('copy');
    textarea.remove();
    previous?.focus();
    if (copied) notify('Скопировано');
    else showDialog('custom',{title:'Скопируй текст',body:'<pre style="white-space:pre-wrap">' + esc(text) + '</pre>'});
  }
}
function createBuild(name,version,loader) {
  return {id:'build-' + Date.now() + '-' + Math.floor(Math.random() * 10000),name,version,loader,ram:prefs.settings.ram,mods:[],packs:[],shaders:[],worlds:[]};
}
function openEditor(id, tab = 'general') {
  if (!build(id) || isBusy()) return;
  $('#toast').textContent = '';
  S.edit = id;
  S.tab = tab;
  S.modSearch = '';
  go('editor');
  $('[data-action="edit-tab"][data-id="' + tab + '"]',stage)?.scrollIntoView({block:'nearest',inline:'nearest'});
}
function validBuildName(name, own = null) {
  if (name.length < 1 || name.length > 40) return 'Введи название от 1 до 40 символов.';
  if (prefs.builds.some(item => item.id !== own && item.name.toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru'))) return 'Сборка с таким названием уже есть.';
  return '';
}
function applyBuildPatch(item, next) {
  Object.assign(item,next);
  for (const entry of item.mods) {
    if (!compatible(mod(entry.id),item)) entry.on = false;
  }
  persist();
  render();
  notify('Сборка сохранена');
}
function applyMod(item, id) {
  const entry = mod(id);
  if (!item || !compatible(entry,item) || isBusy() || item.mods.some(x => x.id === id)) return;
  const dependencies = (entry.deps || []).filter(dep => !item.mods.some(x => x.id === dep && x.on));
  if (dependencies.some(dep => !compatible(mod(dep),item))) { notify('Нет совместимой версии зависимости'); return; }
  const install = () => {
    for (const dependency of dependencies) {
      const current = item.mods.find(x => x.id === dependency);
      if (current) current.on = true;
      else item.mods.push({id:dependency,on:true});
    }
    item.mods.push({id,on:true});
    persist();
    render();
    notify(entry.name + ' добавлен');
  };
  if (dependencies.length) showDialog('confirm',{title:'Установить зависимости?',body:entry.name + ' требует: ' + dependencies.map(dep => mod(dep).name).join(', ') + '.',confirm:'Установить',apply:install});
  else install();
}
function dependsOn(item, id) {
  return item.mods.filter(entry => entry.on && mod(entry.id)?.deps?.includes(id));
}
function changeMod(item,id,remove) {
  const entry = item?.mods.find(x => x.id === id);
  if (!entry || isBusy() || (!remove && !compatible(mod(id),item))) return;
  if (!entry.on && !remove && mod(id)?.deps?.some(dep => !item.mods.some(x => x.id === dep && x.on))) {
    notify('Сначала включи или установи необходимые зависимости');
    return;
  }
  const related = dependsOn(item,id);
  const apply = () => {
    for (const child of related) child.on = false;
    if (remove) item.mods = item.mods.filter(x => x.id !== id);
    else entry.on = !entry.on;
    persist();
    render();
  };
  if (remove || related.length && entry.on) showDialog('confirm',{
    title: remove ? 'Удалить ' + mod(id)?.name + '?' : 'Отключить мод?',
    body: related.length ? 'Зависимые моды также отключатся: ' + related.map(x => mod(x.id).name).join(', ') + '.' : 'Мод исчезнет из этой сборки.',
    confirm:remove ? 'Удалить' : 'Отключить',apply
  });
  else apply();
}
function removeBuild(id) {
  const item = build(id);
  if (!item || isBusy()) return;
  showDialog('confirm',{title:'Удалить сборку?',body:'Сборка «' + item.name + '» исчезнет из списка прототипа.',confirm:'Удалить',apply:() => {
    prefs.builds = prefs.builds.filter(x => x.id !== id);
    if (prefs.selected === id) prefs.selected = prefs.builds[0]?.id || null;
    persist();
    render();
  }});
}
function duplicateBuild(id) {
  const original = build(id);
  if (!original || isBusy()) return;
  let attempt = 1, name;
  do {
    const suffix = attempt === 1 ? ' (копия)' : ' (копия ' + attempt + ')';
    name = original.name.slice(0,40-suffix.length) + suffix;
    attempt++;
  } while (validBuildName(name));
  const item = {...clone(original),id:createBuild(name,original.version,original.loader).id,name};
  prefs.builds.push(item);
  persist();
  closeOverlay(false);
  render();
  notify('Копия сборки создана');
}
function editWorld(item, index) {
  const world = item?.worlds[index];
  if (!world) return;
  const body = '<div class="stack"><p class="meta">Датапаки этого мира</p>' + (world.packs.map((name,packIndex) =>
    '<div class="align"><span class="grow truncate">' + esc(name) + '</span>' + iconButton('trash','Удалить ' + name,'remove-datapack',index + '/' + packIndex,'small','data-game-lock="false" ' + (isBusy() ? 'disabled' : '')) + '</div>').join('') || '<p>Датапаков пока нет.</p>') +
    button('Добавить датапак','world-import',index,'secondary','plus',isBusy() ? 'disabled' : '') + '</div>';
  showDialog('custom',{title:world.name,body});
}
function changeModel(change) {
  change();
  const figure = $('.figure');
  if (figure) {
    figure.style.setProperty('--rotation',S.rotation + 'deg');
    figure.style.setProperty('--zoom',S.zoom);
  }
}
function signedIn(visible) {
  prefs.account = visible;
  prefs.profile = visible ? 'google' : 'local';
  persist();
  render();
}
function connectGoogle() {
  const request = S.dialog;
  request.busy = true;
  updateDialog();
  $('[data-action=cancel-dialog]',dialog)?.focus();
  setTimeout(() => {
    if (request !== S.dialog) return;
    if (S.demo === 'google-error' && !request.failed) {
      request.busy = false;
      request.failed = true;
      S.demo = 'normal';
      updateDialog();
      $('[data-action=connect-google]',dialog)?.focus();
      return;
    }
    cancelDialog();
    signedIn(true);
    notify('Вход через Google выполнен в демонстрации');
  },850);
}
const actions = {
  nav: id => {
    if (id === 'catalog') { S.contentTarget = null; S.backToMods = null; S.search = ''; }
    go(id);
  },
  profile: () => openOverlay('profile'),
  'select-build': () => openOverlay('select-build'),
  'pick-profile': id => {
    if (id === 'google' && !prefs.account) return;
    prefs.profile = id;
    persist(); closeOverlay(); render();
  },
  nickname: () => showDialog('nickname',{title:'Локальный профиль'}),
  'sign-in': () => showDialog('google',{title:'Вход через Google'}),
  'connect-google': connectGoogle,
  'sign-out': () => showDialog('confirm',{title:'Выйти из аккаунта MC World?',body:'Лаунчер переключится на локальный профиль.',confirm:'Выйти',apply:() => signedIn(false)}),
  pick: id => {
    if (!build(id) || isBusy()) return;
    prefs.selected = id;
    S.game = 'idle'; S.launchingServer = null;
    persist(); closeOverlay(); render();
  },
  create: () => showDialog('create',{title:'Новая сборка'}),
  'new-loader': id => {
    S.dialog.loader = id;
    dialog.querySelectorAll('[data-action=new-loader]').forEach(x => {
      x.classList.toggle('active',x.dataset.id === id);
      x.setAttribute('aria-pressed',String(x.dataset.id === id));
    });
  },
  'edit-build': id => openEditor(id),
  'edit-tab': id => { S.tab = id; S.modSearch = ''; render(); getAction(key('edit-tab',id))?.scrollIntoView({block:'nearest',inline:'nearest'}); },
  'build-menu': id => openOverlay('build-menu',id),
  'remove-build': removeBuild,
  duplicate: duplicateBuild,
  'catalog-from-build': () => { S.contentTarget = S.edit; S.backToMods = S.edit; S.search = ''; go('catalog'); },
  'back-mods': () => openEditor(S.backToMods,'mods'),
  'retry-catalog': () => retryCollection('catalog'),
  'retry-wardrobe': () => retryCollection('wardrobe'),
  'install-mod': id => applyMod(targetBuild(),id),
  'toggle-mod': id => changeMod(build(S.edit),id,false),
  'remove-mod': id => changeMod(build(S.edit),id,true),
  'import-content': id => showDialog('import',{title:{packs:'Добавить ресурс-пак',shaders:'Добавить шейдер',worlds:'Добавить мир'}[id],target:id}),
  'remove-content': value => {
    const [tab,index] = value.split('/');
    const item = build(S.edit);
    if (!item || isBusy()) return;
    showDialog('confirm',{title:'Удалить из сборки?',body:'Демонстрационная запись будет удалена.',confirm:'Удалить',apply:() => {
      item[tab].splice(Number(index),1); persist(); render();
    }});
  },
  world: id => editWorld(build(S.edit),Number(id)),
  'world-import': id => { cancelDialog(); showDialog('import',{title:'Добавить датапак',target:'datapacks',world:Number(id)}); },
  'remove-datapack': id => {
    if (isBusy()) return;
    const [world,index] = id.split('/').map(Number);
    const item = build(S.edit);
    cancelDialog();
    showDialog('confirm',{title:'Удалить датапак?',body:'Запись будет удалена из выбранного мира.',confirm:'Удалить',apply:() => {
      item.worlds[world].packs.splice(index,1); persist(); editWorld(item,world);
    }});
  },
  'wardrobe-tab': id => { S.wardrobe = id; S.rotation = id === 'capes' ? 154 : -24; render(); },
  cosmetic: id => {
    const cape = S.wardrobe === 'capes';
    cosmetics()[cape ? 'cape' : 'skin'] = id;
    S.rotation = cape ? 154 : -24;
    persist(); render();
  },
  rotate: () => changeModel(() => { S.rotation += 45; }),
  zoom: id => {
    S.zoom = Math.max(.75,Math.min(1.2,Math.round((S.zoom + (id === 'in' ? .15 : -.15)) * 100) / 100));
    render();
  },
  'refresh-servers': refreshServers,
  players: startPlayers,
  'retry-players': id => startPlayers(id,true),
  'show-players': id => { closeOverlay(false); startPlayers(id); },
  'server-menu': id => openOverlay('server-menu',id),
  'copy-server': id => { const server = S.servers.find(x => x.id === id); if (server) copyText(server.address); },
  server: id => playServer(id),
  'stop-server': id => showDialog('confirm',{title:'Остановить сервер?',body:'Демонстрационный сервер перейдёт в спящий режим.',confirm:'Остановить',apply:() => stopServer(id)}),
  'play-compatible': id => {
    const [server,buildId] = id.split('/');
    const item = build(buildId);
    if (!item) return;
    cancelDialog();
    prefs.selected = item.id; persist(); playServer(server,true);
  },
  'create-from-server': id => {
    const server = S.servers.find(x => x.id === id);
    cancelDialog();
    showDialog('create',{title:'Новая сборка'});
    $('#new-version').value = server.version;
  },
  play: primaryAction,
  'toggle-log': toggleLog,
  'close-log': closeLog,
  'follow-log': () => { S.follow = !S.follow; render(); },
  'copy-log': () => copyText(logText()),
  'download-log': () => download('mc-world-' + S.logSource + '.log',logText()),
  'download-diagnostics': () => download('mc-world-demo-diagnostics.txt','MC World Launcher / демонстрация\n' + JSON.stringify(prefs.settings,null,2) + '\n' + logText()),
  folder: () => showDialog('custom',{title:'Папка игры',body:'<div class="stack"><p class="meta">Демонстрационный путь</p><p style="overflow-wrap:anywhere">' +
    esc(prefs.settings.folder) + '</p>' + button('Скопировать путь','copy-folder','','secondary','copy') + '</div>'}),
  'copy-folder': () => copyText(prefs.settings.folder),
  'change-folder': () => showDialog('folder-choice',{title:'Папка игры'}),
  demo: showDemo,
  'reset-demo': () => { cancelDialog(); prefs = clone(initial); persist(); preset('normal'); notify('Демонстрация сброшена'); },
  'cancel-dialog': cancelDialog,
  'confirm-dialog': () => {
    const apply = S.dialog?.apply;
    cancelDialog();
    apply?.();
  }
};
let drag = null;
stage.addEventListener('pointerdown',event => {
  const model = event.target.closest('.model');
  if (!model || event.button !== 0) return;
  model.setPointerCapture(event.pointerId);
  drag = {x:event.clientX,rotation:S.rotation};
});
stage.addEventListener('pointermove',event => {
  if (drag) changeModel(() => { S.rotation = drag.rotation + (event.clientX - drag.x) * .85; });
});
stage.addEventListener('lostpointercapture',() => { drag = null; });

document.addEventListener('click',event => {
  const element = event.target.closest('button[data-action]');
  if (element && !element.disabled) {
    const {action,id} = element.dataset;
    if (S.overlay && !overlay.contains(element) && S.overlay.key !== element.dataset.key) closeOverlay(false);
    actions[action]?.(id);
  } else if (S.overlay && !overlay.contains(event.target)) closeOverlay(false);
});
document.addEventListener('focusin',event => {
  if (S.overlay && !overlay.contains(event.target) && getAction(S.overlay.key) !== event.target) closeOverlay(false);
});
document.addEventListener('keydown',event => {
  if (event.key === 'Escape' && S.overlay) { event.preventDefault(); closeOverlay(); }
  if (event.key === 'Escape' && !dialog.open && S.page === 'log' && event.target.tagName !== 'INPUT' && !event.defaultPrevented) closeLog();
  if (event.target.matches('.model') && ['ArrowLeft','ArrowRight'].includes(event.key)) {
    event.preventDefault();
    changeModel(() => { S.rotation += event.key === 'ArrowLeft' ? -15 : 15; });
  }
});
dialog.addEventListener('cancel',event => { event.preventDefault(); cancelDialog(); });
dialog.addEventListener('click',event => { if (event.target === dialog) cancelDialog(); });
window.addEventListener('resize',positionOverlay);
document.addEventListener('scroll',event => { if (S.overlay && !overlay.contains(event.target)) positionOverlay(); },true);
document.addEventListener('input',event => {
  const field = event.target;
  const value = field.value;
  if (field.type === 'range') {
    const output = field.parentElement.querySelector('output');
    if (output) output.value = value + ' ГБ';
  }
  if (field.dataset.input === 'catalog-search') { S.search = value; $('#catalog-results').innerHTML = catalogResults(); }
  if (field.dataset.input === 'mod-search') { S.modSearch = value; $('#mod-results').innerHTML = filteredModRows(build(S.edit)); }
  if (field.dataset.input === 'log-search') {
    S.logQuery = value;
    $('#log-lines').innerHTML = logMarkup();
    if (S.follow) $('#log-lines').scrollTop = $('#log-lines').scrollHeight;
  }
  if (field.getAttribute('aria-invalid') === 'true') {
    field.removeAttribute('aria-invalid');
    const error = field.form?.querySelector('.field-error');
    if (error) error.textContent = '';
  }
});
document.addEventListener('change',event => {
  const field = event.target;
  if (field.dataset.input === 'catalog-target') {
    S.contentTarget = field.value;
    const current = targetBuild();
    $('.page-head p',stage).textContent = 'Совместимые моды · ' + current.loader + ' ' + current.version;
    $('#catalog-results').innerHTML = catalogResults();
  }
  if (field.dataset.input === 'log-source' || field.dataset.input === 'log-level') {
    S[field.dataset.input === 'log-source' ? 'logSource' : 'level'] = field.value;
    $('#log-lines').innerHTML = logMarkup();
    if (S.follow) $('#log-lines').scrollTop = $('#log-lines').scrollHeight;
  }
});
function validation(form,message,input = 'name') {
  const error = $('.field-error',form);
  if (error) error.textContent = message;
  const field = form.elements.namedItem(input);
  field?.setAttribute('aria-invalid','true');
  field?.setAttribute('aria-describedby',error.id ||= 'form-error');
  field?.focus();
}
document.addEventListener('submit',event => {
  const form = event.target;
  const type = form.dataset.form;
  if (!type) return;
  event.preventDefault();
  const fields = new FormData(form);
  const name = String(fields.get('name') || '').trim();
  const item = build(S.edit);
  if (type === 'create' || type === 'build') {
    const message = validBuildName(name,type === 'build' ? item?.id : null);
    if (message) { validation(form,message); return; }
    const version = fields.get('version');
    const loader = type === 'create' ? (S.dialog.loader || 'Fabric') : fields.get('loader');
    if (type === 'create') {
      const created = createBuild(name,version,loader);
      prefs.builds.push(created);
      if (!isBusy()) prefs.selected = created.id;
      persist(); cancelDialog();
      if (isBusy()) go('builds');
      else openEditor(created.id);
      notify('Сборка создана');
    } else if (!isBusy()) {
      const next = {name,version,loader};
      const risk = item.mods.filter(x => x.on && !compatible(mod(x.id),next)).length;
      if (risk) showDialog('confirm',{title:'Изменить конфигурацию?',body:'Несовместимые моды будут отключены. Записи останутся в сборке.',confirm:'Сохранить',apply:() => applyBuildPatch(item,next)});
      else applyBuildPatch(item,next);
    }
  } else if (type === 'nickname') {
    const value = String(fields.get('nick')).trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(value)) { validation(form,'Ник должен содержать 3–16 латинских букв, цифр или подчёркиваний.','nick'); return; }
    prefs.nick = value;
    prefs.profile = 'local';
    persist(); cancelDialog(); render(); notify('Локальный профиль сохранён');
  } else if (type === 'settings') {
    Object.assign(prefs.settings,{ram:Number(fields.get('ram')),java:fields.get('java'),unverified:fields.has('unverified')});
    persist(); notify('Настройки сохранены');
  } else if (type === 'ram' && !isBusy()) {
    item.ram = Number(fields.get('ram'));
    persist(); notify('Память сборки сохранена');
  } else if (type === 'folder-choice') {
    if (!name || !/^(?:~?\/|[a-z]:[\\/])/i.test(name)) { validation(form,'Введи абсолютный путь к папке.'); return; }
    prefs.settings.folder = name;
    persist(); cancelDialog();
    $('#game-folder').value = name;
    notify('Папка сохранена');
  } else if (type === 'import' && !isBusy()) {
    const target = S.dialog.target;
    const world = S.dialog.world;
    const items = target === 'datapacks' ? item.worlds[world].packs : item[target];
    if (!name || items.some(x => (typeof x === 'string' ? x : x.name).toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru'))) {
      validation(form,name ? 'Такая запись уже есть.' : 'Введи название.');
      return;
    }
    items.push(target === 'worlds' ? {name,packs:[]} : name);
    persist(); cancelDialog(); render();
    if (target === 'datapacks') editWorld(item,world);
    notify('Содержимое добавлено');
  } else if (type === 'demo') {
    const name = fields.get('preset'); cancelDialog(); preset(name);
  }
});
render();
