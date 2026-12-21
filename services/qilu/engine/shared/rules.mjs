// City presets describe the game played here, not municipal regulations.
export const regions = {
  jinan: {
    name:'济南', title:'泉城定副赛', short:'7 副 · 免贡', deals:7, minutes:0, tribute:false,
    intro:'每轮最多 7 副。第二副起由上副上游领出，手牌不交换。提前过 A 即胜，否则打满后比级数。',
    source:'2023 中国职工竞技掼蛋锦标赛济南站（副数、免贡）',
    url:'https://www.wenlvtiyu.com/mls/games/detail/id/43.html',
    tips:[
      '只打 7 副。先认清本副能不能冲上游，开头用小连对清掉零散的中小对子。',
      '免贡时下一副不会换来大牌。搭档只剩两张且正领出，能把一对走完就留住你的炸弹。',
      '第 7 副若落后两级，只拿上游还不够。争取和搭档包下前两名，才有机会靠三级反超。',
      '最后一副领先一级而对方已拿上游时，争取和搭档拿下二、三游。把另一名对手压在下游，才有机会保平。'
    ]
  },
  qingdao: {
    name:'青岛', title:'海滨限时赛', short:'9 副 · 50 分钟 · 免贡', deals:9, minutes:50, tribute:false,
    intro:'每轮 50 分钟、最多 9 副，先到任一上限即收尾。免贡，上副上游先出。过 A 可提前结束。',
    source:'2024 中国职工掼蛋锦标赛青岛站（时间、副数、免贡）',
    url:'https://www.cesa.org.cn/xhxm/gdjbs/Content_5123.shtml',
    tips:[
      '9 副和 50 分钟两个上限同时生效。别人出牌时先理好顺子和三连对，到你就能决定是否压。',
      '上游下副还能先手。搭档快走完时，尽量用他能接的牌型送他上游，给下一副争个先手。',
      '快到时限就按最后一副估算级差。差两级时，与其单独抢上游，不如多留一次回手去争双上。',
      '免贡且对方已到 A 时，至少卡住对方一人拿下游。必要时拆掉小炸弹，争取你方两人都先走完。'
    ]
  },
  weifang: {
    name:'潍坊', title:'风筝之都过 A 赛', short:'过 A · 标准贡还', deals:0, minutes:0, tribute:true,
    intro:'本游戏的不限时、不限副预设。第二副起按标准规则进贡、还牌或抗贡，一方过 A 时结束。',
    source:'本游戏预设 · 贡还与过 A 参照《竞技掼蛋竞赛规则（试行）》',
    url:'https://hy.lingti.com/rules/jingji-guandan-2022',
    tips:[
      '打到过 A 才结束。拿到贡牌后重新理牌，还牌尽量选不成组的单张，避开顺子缺口。',
      '搭档先走会留下借风机会。看见他打完最后一手，先别急着盖住，等能否接风取得领出。',
      '下一副进贡者先出。进贡时有同点可选，就把破坏同花顺最少的那张送走，保留可连出的牌组。',
      '自己方打 A 时，光有上游还不够。搭档手牌偏弱就留一手炸弹，必要时截断对方，再送搭档走到三游。'
    ]
  },
  linyi: {
    name:'临沂', title:'沂蒙计时赛', short:'40 分钟 · 标准贡还', deals:0, minutes:40, tribute:true,
    intro:'每轮 40 分钟，不限副数。采用标准贡还，过 A 可提前取胜。到时完成正在进行的一副再比级数。',
    source:'2023 临沂市牌类运动协会友谊赛报道（时长）',
    url:'https://linyi.dzwww.com/pingyi/news/202312/t20231218_13346339.htm',
    tips:[
      '40 分钟不限定副数。进贡前先找出所有同点最大牌，看哪种花色对顺子最没用。',
      '双下时两人合计有两张大王就能抗贡。系统确认抗贡后上游先出，准备好配合搭档的接牌。',
      '时间将尽且落后一级，要争取至少升两级。先拆解自己还差几手走完，再决定炸弹该不该现在用。',
      '计时末段如果对手先走一个人，必须盯住他的搭档。用上手压住能接风的那张，减少对方再拿二游的机会。'
    ]
  }
};
export const defaultRegion = 'qingdao';
export const bots = [
  null,
  {name:'新手', role:'乐乐', avatar:3, points:6, style:'先走小牌，节奏轻松'},
  {name:'进阶', role:'小紫', avatar:4, points:12, style:'保留牌型，配合队友'},
  {name:'高手', role:'老齐', avatar:5, points:20, style:'算手控牌，紧盯残局'}
];
export const onlineWin = 30;
export const places = ['上游','二游','三游','下游'];
export const isRegion = id => typeof id === 'string' && Object.hasOwn(regions,id);
export const isLevel = x => Number.isInteger(x) && x>=1 && x<=3;
// Only opposing seats determine the practice reward. A human in a practice
// room is valued like the middle tier so changing one's teammate cannot farm points.
export function winPoints(mode, seats, seat) {
  if (mode==='online') return onlineWin;
  return Math.round((bots[seats[(seat+1)%4].bot || 2].points
    + bots[seats[(seat+3)%4].bot || 2].points)/2);
}
export function roundEnd(region, match, now) {
  const rules=regions[region];
  if (match.passed) return {winner:match.team,reason:'过 A'};
  if (rules.deals && match.number>=rules.deals || match.until && now>=match.until) {
    const [a,b]=match.levels;
    return {winner:a===b ? -1 : a>b ? 0 : 1,
      reason: rules.deals && match.number>=rules.deals ? '已打满 '+rules.deals+' 副' : '比赛时间到'};
  }
  return null;
}
