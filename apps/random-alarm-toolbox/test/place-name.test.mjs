/**
 * #13 短地点名单测（列表/常用地点 chip 展示用，存储与智能体仍用完整释义）
 * node test/place-name.test.mjs
 */
import { shortPlaceName, collectCommonPlaces } from '../common/location/current.js';
import { buildUserMessage } from '../common/agent/llm/prompt.js';

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('PASS  ' + name);
  } else {
    fail += 1;
    console.log('FAIL  ' + name + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
  }
}

const FULL = '42栋，信息技术学院最大教学楼，多数老师或导员的办公室';

console.log('[1] 短地点名规则');
check('截图里的 42 栋释义只保留前两个短句', shortPlaceName(FULL) === '42栋，信息技术学院最大教学楼', shortPlaceName(FULL));
check('两个短句后仍超长时截断并加省略号', shortPlaceName('一号实验楼东侧入口，三层最里面那间机房，常用来上机') === '一号实验楼东侧入口，三层最里面那…', shortPlaceName('一号实验楼东侧入口，三层最里面那间机房，常用来上机'));
check('单个长句按 16 字截断加省略号', shortPlaceName('这是一个特别特别长的地点名称没有任何标点符号') === '这是一个特别特别长的地点名称没有…', shortPlaceName('这是一个特别特别长的地点名称没有任何标点符号'));
check('短地点名原样保留', shortPlaceName('图书馆三楼') === '图书馆三楼' && shortPlaceName('家') === '家');
check('英文逗号/句号/换行也视为短句分隔', shortPlaceName('42栋, 信息学院。 其余说明') === '42栋，信息学院', shortPlaceName('42栋, 信息学院。 其余说明'));
check('空值与空白返回空串', shortPlaceName('') === '' && shortPlaceName('   ') === '' && shortPlaceName(null) === '' && shortPlaceName(undefined) === '');
check('不修改传入的完整字符串', FULL === '42栋，信息技术学院最大教学楼，多数老师或导员的办公室');

console.log('\n[2] 完整释义仍保留给存储与智能体');
const common = collectCommonPlaces({
  lexiconEntries: [{ term: '42栋', meaning: FULL, type: 'place' }],
  recentTodos: [],
  defaults: []
});
check('常用地点数据本身保留完整释义', common[0] === FULL);
check('常用地点 chip 展示用短名', shortPlaceName(common[0]) === '42栋，信息技术学院最大教学楼');
const msg = buildUserMessage({ title: '学习', place: FULL, mode: 'compact', today: '2026-12-14' });
check('传给智能体的地点仍是完整释义', msg.indexOf('地点：' + FULL) >= 0, msg);
const fullMsg = buildUserMessage({ title: '学习', place: '图书馆三楼', mode: 'daily', today: '2026-12-14' });
check('原本短地点传给智能体不变', fullMsg.indexOf('地点：图书馆三楼') >= 0);

console.log('\n===== PASS ' + pass + '  FAIL ' + fail + ' =====');
process.exit(fail ? 1 : 0);
