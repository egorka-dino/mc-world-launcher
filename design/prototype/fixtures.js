'use strict';

window.DEMO = {
  versions: ['26.3', '1.21.1', '1.20.1', '1.19.2'],
  loaders: ['Vanilla', 'Fabric', 'Forge', 'NeoForge', 'Quilt', 'OptiFine'],
  loadInfo: {
    Vanilla: ['#9ec68c', 'box', 'Чистая игра'],
    Fabric: ['#dcc6a2', 'layers', 'Лёгкие моды'],
    Forge: ['#abc2ed', 'cpu', 'Классические моды'],
    NeoForge: ['#ecc799', 'package', 'Современные моды'],
    Quilt: ['#c5b4ef', 'box', 'Экосистема Quilt'],
    OptiFine: ['#dfac90', 'sun', 'Графика и шейдеры']
  },
  builds: [
    {id:'survival', name:'Survival', version:'1.21.1', loader:'Fabric', ram:4, mods:[{id:'fabric-api', on:true},{id:'sodium',on:true},{id:'iris',on:true},{id:'mod-menu',on:false}], packs:['Fresh Animations'], shaders:['Complementary Reimagined'], worlds:[{name:'Долина у озера', packs:['Деревни и дороги']}]},
    {id:'vanilla', name:'Vanilla', version:'26.3', loader:'Vanilla', ram:3, mods:[], packs:[], shaders:[], worlds:[{name:'Новый мир',packs:[]}]},
    {id:'industry', name:'Industrial World', version:'1.20.1', loader:'Forge', ram:6, mods:[{id:'create',on:true},{id:'jei',on:true}], packs:[], shaders:[], worlds:[]},
    {id:'adventure', name:'Better Minecraft RPG Adventure', version:'1.21.1', loader:'NeoForge', ram:8, mods:[], packs:[], shaders:[], worlds:[]}
  ],
  servers: [
    {id:'gg', name:'GGcraftr4r', tone:'#a9cd8a', icon:'box', status:'online', max:20, players:['phantom','Steve','Alex'], version:'1.21.1', address:'gg.example.test'},
    {id:'enot', name:'enot-poloskunMINECRA', tone:'#ddb895', icon:'moon', status:'sleep', max:20, players:[], version:'1.20.1', address:'enot.example.test'},
    {id:'geyser', name:'Geyser_craft', tone:'#8fc2df', icon:'globe', status:'online', max:10, players:['Ranger','Enderman'], version:'1.21.1', address:'geyser.example.test'},
    {id:'egorka', name:'egorkadino', tone:'#c6b3db', icon:'layers', status:'sleep', max:20, players:[], version:'1.21.1', address:'egorka.example.test'}
  ],
  catalog: [
    {id:'sodium', name:'Sodium', author:'CaffeineMC', desc:'Больше кадров и плавная отрисовка', loaders:['Fabric','NeoForge'], versions:['1.21.1','1.20.1'], icon:'cpu', tone:'#acd48b'},
    {id:'lithium', name:'Lithium', author:'CaffeineMC', desc:'Оптимизация игровой логики', loaders:['Fabric','NeoForge'], versions:['1.21.1','1.20.1'], icon:'box', tone:'#a8c6e8'},
    {id:'fabric-api', name:'Fabric API', author:'FabricMC', desc:'Общие интерфейсы для модов Fabric', loaders:['Fabric'], versions:['1.21.1','1.20.1','1.19.2'], icon:'layers', tone:'#dac8aa'},
    {id:'iris', name:'Iris Shaders', author:'Iris Project', desc:'Поддержка шейдеров', loaders:['Fabric','NeoForge'], versions:['1.21.1','1.20.1'], icon:'sun', tone:'#eaac8c', deps:['sodium']},
    {id:'mod-menu', name:'Mod Menu', author:'TerraformersMC', desc:'Список установленных модов в игре', loaders:['Fabric','Quilt'], versions:['1.21.1','1.20.1','1.19.2'], icon:'puzzle', tone:'#bca5eb', deps:['fabric-api']},
    {id:'create', name:'Create', author:'simibubi', desc:'Механизмы и автоматизация', loaders:['Forge','NeoForge'], versions:['1.20.1','1.21.1'], icon:'settings', tone:'#eacc96'},
    {id:'jei', name:'JEI', author:'mezz', desc:'Просмотр рецептов и предметов', loaders:['Forge','NeoForge'], versions:['1.21.1','1.20.1','1.19.2'], icon:'archive', tone:'#abc4e5'},
    {id:'culling', name:'Entity Culling', author:'tr7zw', desc:'Оптимизация видимости сущностей', loaders:['Fabric','Forge','NeoForge'], versions:['1.21.1','1.20.1'], icon:'eye', tone:'#cabbe3'}
  ],
  skins: [['phantom','Фантом','#637249','#b39273'],['ranger','Следопыт','#577847','#ad8e61'],['miner','Шахтёр','#8c633d','#9f7861'],['alex','Алекс','#789065','#b5976d'],['ember','Искра','#954a5d','#b37d6e'],['frost','Иней','#657f9b','#ac9b8c']],
  capes: [['forest','Лесной'],['dusk','Закат'],['ice','Северный']],
  logs: [
    ['14:32:03','INFO','Лаунчер готов. Активная сборка Survival (Fabric 1.21.1).'],
    ['14:32:05','INFO','Получен список серверов: 4.'],
    ['14:33:19','INFO','Проверяем файлы игры и библиотеки.'],
    ['14:33:21','INFO','Найдена Java 21 (arm64).'],
    ['14:33:23','WARN','Предыдущий опрос Geyser_craft занял больше обычного.'],
    ['14:33:26','INFO','Fabric Loader и 3 активных мода готовы.'],
    ['14:33:27','ERROR','Предыдущая попытка соединения: истекло время ожидания.'],
    ['14:33:32','INFO','Клиент завершился с кодом 0.']
  ]
};
