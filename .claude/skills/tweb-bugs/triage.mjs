import {existsSync, readFileSync} from 'node:fs';

const weights = {severity: 3, repro_prob: 2, breadth: 2, community: 1.5, age: 1, regression: 1.5, data_loss: 2, clear_repro: 1};
const total = Object.values(weights).reduce((sum, weight) => sum + weight, 0);

function score(issue) {
  let sum = 0;
  for(const [name, weight] of Object.entries(weights)) {
    const value = issue[name];
    if(!Number.isFinite(value) || value < 1 || value > 10) throw new Error('Supply ' + name + ' as a number from 1 to 10.');
    sum += weight * value;
  }
  const score = sum / total;
  const priority = score >= 8 ? 'Critical' : score >= 6 ? 'High' : score >= 4 ? 'Medium' : 'Low';
  return {...issue, score, priority};
}

function fromGitHub(issue) {
  if(issue.pull_request) return [];
  const labels = (issue.labels || []).map((label) => label.name ?? label);
  if(labels.some((label) => /^(feature|enhancement)$/i.test(label))) return [];
  if(!Number.isInteger(issue.number)) throw new Error('Pass GitHub issue pages from gh api --paginate --slurp.');
  const {number, title, created_at, updated_at, body = '', reactions = {}} = issue;
  const sections = (body || '').split(/^(?:#{1,6} +|\*\*)(.+?)(?:\*\*)?\s*$/gm);
  const section = (name) => sections.flatMap((part, i) =>
    i % 2 && name.test(part) ? [sections[i + 1].trim()] : []).join('\n');
  return [{
    id: 'github-' + number, platform: 'github', number, title, body: body || '',
    status: issue.state, url: issue.html_url, created_at, updated_at,
    votes: {up: (reactions['+1'] || 0) + (reactions.heart || 0), down: reactions['-1'] || 0, total: reactions.total_count || 0},
    comments_count: issue.comments, tags: [], labels, author: issue.user?.login,
    device_info: section(/^(device|environment|desktop|smartphone)\b/i),
    steps_to_reproduce: section(/^(steps )?to reproduce\b/i)
  }];
}

const categories = new Set([
  'video-playback', 'audio', 'calls', 'downloads', 'message-input', 'message-display',
  'message-status', 'drafts', 'notifications', 'stickers-emoji', 'ui-rendering', 'scrolling',
  'performance', 'settings', 'auth-login', 'folders-archive', 'search', 'media-upload',
  'reactions', 'polls', 'keyboard-shortcuts', 'rtl-layout', 'bots', 'premium-payments',
  'contacts', 'dark-mode', 'profile', 'privacy', 'scheduled-messages', 'stories',
  'mini-apps', 'browser-compat', 'other'
]);
const vague = 'report too vague to determine root cause';

function duplicates(bugs) {
  const seen = new Set();
  const groups = new Map();
  for(const {n, rp, cat} of bugs) {
    if(!Number.isInteger(n) || typeof rp !== 'string' || !rp.trim() || !cat) {
      throw new Error('Each diagnosis needs an integer n, a nonempty rp and a cat.');
    }
    const words = rp.trim().split(/\s+/).length;
    if(words < 5 || words > 15) throw new Error('Use 5 to 15 words for the root problem of issue ' + n + '.');
    if(!categories.has(cat)) throw new Error('Use a category from triage.mjs schema for issue ' + n + '.');
    if(rp.trim().toLowerCase() === vague && cat !== 'other') throw new Error('Use other for vague reports.');
    if(seen.has(n)) continue;
    seen.add(n);
    const key = rp.trim().toLowerCase();
    if(key === vague) continue;
    if(!groups.has(key)) groups.set(key, []);
    groups.get(key).push({n, rp, cat});
  }
  return Object.fromEntries([...groups].filter(([, issues]) => issues.length > 1).sort((a, b) => b[1].length - a[1].length));
}

function communities(queries, graphPath, labelsPath) {
  const {nodes} = JSON.parse(readFileSync(graphPath, 'utf8'));
  const labels = existsSync(labelsPath) ? JSON.parse(readFileSync(labelsPath, 'utf8')) : {};
  return queries.map(({id, keywords}) => {
    if(!id || !Array.isArray(keywords) || keywords.length < 3 || keywords.length > 8 ||
      keywords.some((term) => typeof term !== 'string')) throw new Error('Supply an issue id and 3 to 8 keywords.');
    const terms = keywords.map((term) => term.toLowerCase()).filter((term) => term.length > 2);
    const matches = nodes.map(({community = -1, label = '', source_file = ''}) => {
      const name = label.toLowerCase();
      const path = source_file.toLowerCase();
      const score = terms.reduce((sum, term) => sum + 2 * Number(name.includes(term)) + Number(path.includes(term)), 0);
      return {community, label, source_file, score};
    }).filter(({score}) => score).sort((a, b) => b.score - a.score).slice(0, 10);
    const groups = new Map();
    for(const {community, label, source_file} of matches) {
      if(!groups.has(community)) groups.set(community, {
        id: community, name: labels[community] ?? 'Community ' + community, key_files: [], nodes: []
      });
      const group = groups.get(community);
      group.nodes.push(label);
      if(source_file && !group.key_files.includes(source_file)) group.key_files.push(source_file);
    }
    const [primary, ...related] = [...groups.values()].slice(0, 3);
    return {id, graph_root: primary ? {primary_community: primary, related_communities: related} : null};
  });
}

if(process.argv[2] === 'schema') {
  console.log(JSON.stringify({categories: [...categories], rootProblemWords: [5, 15], vague: {rp: vague, cat: 'other'}}));
  process.exit(0);
}

const data = JSON.parse(readFileSync(0, 'utf8')).flat();
switch(process.argv[2]) {
  case 'communities':
    console.log(JSON.stringify(communities(data, process.argv[3] || 'graphify-out/graph.json', process.argv[4] || '.graphify_labels.json')));
    break;
  case 'github': console.log(JSON.stringify(data.flatMap(fromGitHub))); break;
  case 'score': console.log(JSON.stringify(data.map(score).sort((a, b) => b.score - a.score))); break;
  case 'duplicates': console.log(JSON.stringify(duplicates(data))); break;
  default: throw new Error('Select schema, github, score, communities or duplicates. Supply a JSON array on stdin.');
}
