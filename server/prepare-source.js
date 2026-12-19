import { cities, solarTerms } from '../src/templates.js';
import { total } from '../src/edit-limits.js';

const digits = '零一二三四五六七八九';
function numberText(text) {
  return text.normalize('NFKC').replace(/\s+/g, '').replace(/([零〇一二两三四五六七八九十百]+)(?:点([零〇一二两三四五六七八九]+))?/g, (_, token, decimal) => {
    let amount = 0, current = 0;
    for (const char of token.replaceAll('两', '二').replaceAll('〇', '零')) {
      if (char === '十' || char === '百') {
        amount += (current || 1) * (char === '百' ? 100 : 10);
        current = 0;
      } else current = current * 10 + digits.indexOf(char);
    }
    const fraction = decimal?.replaceAll('两', '二').replaceAll('〇', '零');
    return String(amount + current) + (fraction ? '.' + [...fraction].map(char => digits.indexOf(char)).join('') : '');
  });
}

const templateTerms = {
  1: /标准(?:场|退台|基准)|(?:模板|场景)1(?!\d)/, 2: /双邻楼|(?:模板|场景)2(?!\d)/,
  3: /空白(?:红线)?沙盘|(?:模板|场景)3(?!\d)/, T1: /T1(?!\d)|老旧小区/i, T2: /T2(?!\d)|校园双朝向/i,
};
const actionTerms = {
  ADD_ONE_TOP_FLOOR: /(?:加(?:建|盖|高)?|增(?:加|建|设|高)?)(?:顶楼|顶层)?(?:1)?层/,
  REMOVE_ONE_TOP_FLOOR: /(?:减(?:少|去|掉)?|降(?:低)?|去掉|移除)(?:顶楼|顶层)?(?:1)?层/,
  SPLIT_TOP_FLOOR: /(?:拆(?:分|开)?|分拆)(?:最?顶层(?:段)?|顶段|最高层)/,
};
const negative = /(?:禁止|严禁|不得|不允许|不可以|不能|不可|不准|不许|不要|拒绝|勿|不再|不(?=加|增|减|降|拆|保护))/;
const buildRequest = /建(?:楼|造|设|模|1栋|1座)|搭建|(?:放置|布置).{0,12}楼|拟建楼|主楼|项目楼/;
const floorChange = /(?:加(?:建|到|高|盖)?|增(?:加|高|至)?|减(?:少|到)?|降(?:低|到)?)(?:\d+)?(?:楼层|层)|拆(?:分|开)?顶(?:层|段)/;
const sceneSubject = /^(?:拟建楼|主楼|邻楼|[东西南北](?:侧|边)?(?:邻楼|楼)|N[1-4](?!\d)|用地|红线|地块|场地|模板|场景|沙盘|保护范围|窗位|首层|顶层|层数|楼层|净距|间距|宽度?|面宽|进深|深度?|测点高|居中|靠[东西南北]|\d+(?:\.\d+)?(?:层|米|m\b))/i;
const sideChars = { N: '北', S: '南', E: '东', W: '西' };
const dimensionNames = { width: '宽(?:度)?|面宽', depth: '进深|纵深|深(?:度)?', floors: '层数|楼层数',
  gapMeters: '净间距|楼间距|间距|净距|相距|相隔|距离|间隔', refHeight: '测点(?:参考)?高(?:度)?|窗位参考点高|(?:窗位)?参考高(?:度)?|窗高' };
const number = '([-+]?\\d+(?:\\.\\d+)?)';
const metric = '(?:米|m(?![a-z0-9²]))?(?![a-z\\d.米厘毫千平方层%㎡英尺])';
const labeledMeasure = new RegExp(`(?:${Object.values(dimensionNames).join('|')})(?:为|是|设为|取|约|=|:)?${number}(?:米|m|层)?`, 'gi');

function measurements(source) {
  const values = new Map();
  function add(key, value) {
    if (!values.has(key)) values.set(key, new Set());
    values.get(key).add(Number(value));
  }
  source = source.replace(new RegExp(`${number}(?:米|m)?[×x＊*乘]${number}${metric}`, 'gi'), (_, width, depth) => {
    add('width', width); add('depth', depth); return '|';
  });
  for (const [key, words] of Object.entries(dimensionNames)) {
    const unit = key === 'floors' ? '(?:层)?(?![\\d.米])' : metric;
    source = source.replace(new RegExp(`(?:${words})(?:为|是|设为|取|约|=|:)?${number}${unit}`, 'gi'), (_, value) => {
      add(key, value); return '|';
    });
  }
  for (const [, value] of source.matchAll(new RegExp(`${number}层(?!数)`, 'g'))) add('floors', value);
  for (const [key, words] of Object.entries(dimensionNames)) {
    if (key === 'floors') continue;
    for (const [, value] of source.matchAll(new RegExp(`${number}(?:米|m)(?:的)?(?:${words})`, 'gi'))) add(key, value);
  }
  return values;
}

function sections(source) {
  const owner = /(?:(\d+(?:\.\d+)?层)(?:的)?)?(用地(?:红线)?|地块|场地|拟建(?:建筑|楼)?(?:B)?|主楼|项目楼|楼体B|[东西南北](?:侧|边|面|方)?(?:放置|布置|设置|放|设|有|的)?(?:1栋)?(?:\d+层的?)?(?:邻楼|教学楼|宿舍楼|住宅楼|楼)|邻楼(?:N[1-4])?|N[1-4](?![\d-]))/gi;
  const groups = [{ owner: 'project', body: '' }];
  let start = 0;
  for (const match of source.matchAll(owner)) {
    groups.at(-1).body += source.slice(start, match.index);
    const name = match[2];
    const type = /用地|地块|场地/.test(name) ? 'site' : /^(?:拟建|主楼|项目楼|楼体B)/i.test(name) ? 'project' : 'neighbor';
    groups.push({ owner: type, name, body: match[0] });
    start = match.index + match[0].length;
  }
  groups.at(-1).body += source.slice(start);
  return groups;
}

function matchNumbers(group, actual, allowed, spans, prefix) {
  let end = 0;
  for (const match of group.matchAll(labeledMeasure)) {
    const ownerEnd = match.index + Number(match[0].startsWith('楼间距'));
    const owner = group.slice(end, ownerEnd).split(/[,;:。!?、|]|并且|希望|想要|要求|请|说|(?:旁边?|附近|边上)的?/).at(-1).replace(/的$/, '');
    if (owner && !sceneSubject.test(owner) && !/(?:楼[AB]?|建筑|楼体B?|基底|\d+(?:栋|米|m|层))$/i.test(owner)) return false;
    end = match.index + match[0].length;
  }
  const found = measurements(group);
  for (const [key, values] of found) {
    if (!allowed.includes(key) || values.size !== 1 || !values.has(actual[key])) return false;
  }
  return allowed.every(key => {
    if (actual[key] == null) return true;
    const span = spans[prefix + key];
    return found.get(key)?.has(actual[key]) && (!span ||
      [...numberText(span).matchAll(/[-+]?\d+(?:\.\d+)?/g)].some(([value]) => Number(value) === actual[key]));
  });
}

function layoutMatches(intent, source, spans) {
  const groups = sections(source.replace(/与(?:拟建楼B?|主楼)(?=间距|净距)/gi, '')
    .replace(/距(?:离)?(?:拟建楼B?|主楼)(?=[为是:=]?\d)/gi, '净距'));
  const byOwner = name => groups.filter(group => group.owner === name).map(group => group.body).join('|');
  const project = byOwner('project');
  if (!matchNumbers(project, intent.project, ['width', 'depth', 'floors'], spans, 'project.') ||
      !matchNumbers(byOwner('site'), intent.site ?? {}, ['width', 'depth'], spans, 'site.')) return false;
  const anchors = Object.entries(sideChars).filter(([, side]) =>
    new RegExp(`(?:靠|贴|沿|位于|紧邻)${side}|${side}(?:边|侧|面|缘)(?:红线|放置|定位|布置)`).test(project)).map(([key]) => key);
  if (/居中|中心|中央/.test(project)) anchors.push('center');
  if (anchors.length !== (intent.project.anchorEdge == null ? 0 : 1) ||
      (anchors.length && anchors[0] !== intent.project.anchorEdge)) return false;
  const neighborGroups = groups.filter(group => group.owner === 'neighbor');
  const neighbors = intent.neighbors ?? [];
  if (neighbors.length !== neighborGroups.length) return false;
  return neighbors.every((spec, index) => {
    const group = neighborGroups[index], direction = sideChars[spec.side];
    if (!(group.name.startsWith(direction) || new RegExp(`(?:在|位于|放在)?${direction}(?:方|面|侧)`).test(group.body))) return false;
    if (spec.align != null) {
      const alongX = spec.side === 'N' || spec.side === 'S';
      const end = spec.align === 'west' ? (alongX ? '西' : '北') : (alongX ? '东' : '南');
      const alignment = spec.align === 'center' ? /居中|中心|中央/ : new RegExp(`靠${end}|${end}(?:对齐|端|侧对齐)`);
      if (!alignment.test(group.body)) return false;
    }
    return matchNumbers(group.body, spec, ['width', 'depth', 'floors', 'gapMeters', 'refHeight'], spans, `neighbors.${index}.`);
  });
}

function calendarMatches(intent, source) {
  return [[cities, 'city'], [solarTerms, 'solarTerm']].every(([dictionary, key]) => {
    const mentions = Object.keys(dictionary).filter(name => source.includes(name));
    return mentions.length ? mentions.length === 1 && mentions[0] === intent[key] : intent[key] == null;
  });
}

const demandVerb = /(必须|务必|要求|保留|预留|留出|避开|绕开|避让|不得|禁止|确保|兼顾|还要|还需|还得|保护(?!范围))/;
const avoidance = /^(?:避开|绕开|避让)$/;
const compact = phrase => phrase.normalize('NFKC').replace(/\s/g, '');

function demandObjectMapped(object, verb, quoted) {
  const target = (object.replace(/^.*(?:旁边?|附近|边上|周围)(?:的)?/, '') || object).replace(/^[:“「]+|[”」]+$/g, '');
  if (!target || quoted(target)) return true;
  const nouns = target.split('的').filter(Boolean);
  if (avoidance.test(verb) && !quoted(nouns.at(-1))) return false;
  return nouns.every(noun => {
    const subject = numberText(noun).replace(/^(?:当前|现有|原有|全部|所有|优先|纳入|给|把|将|对|仅|先|按)+/, '');
    return !subject || quoted(noun) || sceneSubject.test(subject) || buildRequest.test(subject) || floorChange.test(subject) ||
      Object.values(templateTerms).some(pattern => pattern.test(subject)) || Object.hasOwn(cities, subject) ||
      Object.hasOwn(solarTerms, subject.replace(/日$/, '')) || (subject.endsWith('楼') && buildRequest.test(numberText(target)));
  });
}

function demandsMapped(source, excerpts) {
  const quoted = object => Boolean(object) && excerpts.some(phrase => phrase.includes(object));
  for (const clause of source.split(/[,;。!?]|并且|另外|同时/)) {
    const parts = clause.split(demandVerb);
    for (let index = 1; index < parts.length; index += 2) {
      const body = parts[index + 1] || (index === parts.length - 2 ? parts[0] : '');
      if (!body.split(/、|以及|和|与|并|且/).every(object => demandObjectMapped(object, parts[index], quoted))) return false;
    }
  }
  return true;
}

export function prepareSourceMatches(intent, scene, text, spans, unmapped, unsupported) {
  const original = compact(text), excerpts = unmapped.map(compact);
  for (const [word] of original.matchAll(unsupported)) {
    if (!excerpts.some(phrase => phrase.toLowerCase().includes(word.toLowerCase()))) return false;
  }
  if (!demandsMapped(original, excerpts)) return false;
  let supported = text;
  for (const phrase of [...unmapped].sort((left, right) => right.length - left.length)) {
    const boundary = demandVerb.exec(phrase.trimStart())?.index === 0 ? '，' : '';
    supported = supported.replaceAll(phrase, boundary + '\u0000');
  }
  const source = numberText(supported.split(/[,，;；。!！?？、]|还要|并且|同时/).flatMap(clause => {
    const parts = clause.split(/(?=绕开|避开|避让|预留|留出|保留|考虑)/);
    const external = parts.findIndex(part => part.includes('\u0000'));
    return external < 0 ? parts : parts.slice(0, external);
  }).join(','));
  const clauses = numberText(text).split(/[,;。!？?]|但是|但|而是|只能/);
  const denied = clauses.flatMap(clause => clause.split(negative).slice(1));
  if (intent.kind === 'edit_action') {
    const action = actionTerms[intent.actionId];
    return !/邻楼|[东西南北](?:侧|边|面)?楼|基线\s*A?|N\d+/i.test(source) &&
      action.test(source) && clauses.some(clause => action.test(clause) && !negative.test(clause)) &&
      !denied.some(part => action.test(part)) &&
      [...source.matchAll(/(\d+)层(?:的)?(?:拟建楼|楼)/g)].every(([, count]) => Number(count) === total(scene.b));
  }
  if (intent.kind === 'protect_scope') {
    const ids = [...new Set(source.toUpperCase().match(/N\d+/g) ?? [])];
    const named = ids.length ? ids.length === 1 && ids[0] === intent.buildingId :
      scene.neighbors.length === 1 && /邻楼/.test(source) && !/[东西南北]/.test(source);
    return named && /保护|纳入/.test(source) && !denied.some(part => /保护|纳入/.test(part)) &&
      ![...source.replace(/N\d+/gi, '').matchAll(/(\d+)[层楼]/g)].some(([, count]) => Number(count) !== 1) &&
      intent.groundOnly === /首层|底层|地面层|(?:第)?1[层楼]/.test(source.replace(/N\d+/gi, ''));
  }
  if (!calendarMatches(intent, source)) return false;
  if (intent.kind === 'seed_template') {
    const chosen = templateTerms[intent.templateId];
    if (!chosen.test(source) || denied.some(part => chosen.test(part)) || /(?<!拟)建楼|建1栋|建造/.test(source)) return false;
    const groups = sections(source);
    if (['2', 'T2'].includes(intent.templateId) && intent.neighborFloors != null &&
      groups.some(group => group.owner === 'neighbor' && /[东西南北]|N\d/i.test(group.name))) return false;
    return [['project', 'projectFloors'], ['neighbor', 'neighborFloors']].every(([owner, key]) => {
      const body = groups.filter(group => group.owner === owner).map(group => group.body).join('|');
      return matchNumbers(body, { floors: intent[key] }, ['floors'], { floors: spans[key] }, '');
    });
  }
  return buildRequest.test(source) && !denied.some(part => buildRequest.test(part)) &&
    !floorChange.test(source) && !/模板|保护|纳入/.test(source) && layoutMatches(intent, source, spans);
}
