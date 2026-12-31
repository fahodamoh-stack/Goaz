'use strict';

// Arabic content for the ! games. Kept separate from the English banks in
// src/games/index.js so neither set of games can break the other.

const WORDS = [
  { word: 'كتاب', hint: 'بتقراه' },
  { word: 'مدرسه', hint: 'بتروحها الصبح' },
  { word: 'قمر', hint: 'بيطلع بالليل' },
  { word: 'شمس', hint: 'بتنور النهار' },
  { word: 'بحر', hint: 'فيه سمك وملح' },
  { word: 'قلم', hint: 'بتكتب بيه' },
  { word: 'جبل', hint: 'عالي اوي' },
  { word: 'سمكه', hint: 'بتعيش في المايه' },
  { word: 'ورده', hint: 'ريحتها حلوه' },
  { word: 'تفاحه', hint: 'فاكهه حمرا' },
  { word: 'سياره', hint: 'بتمشي على أربع عجلات' },
  { word: 'طيارة', hint: 'بتطير في السما' },
  { word: 'حاسوب', hint: 'بتشتغل عليه' },
  { word: 'مفتاح', hint: 'بتفتح بيه الباب' },
  { word: 'ساعه', hint: 'بتقول الوقت' },
  { word: 'نجمه', hint: 'بتلمع في السما' },
  { word: 'مطر', hint: 'بينزل من السحاب' },
  { word: 'قهوه', hint: 'مشروب الصبح' },
  { word: 'شباك', hint: 'بتشوف منه بره' },
  { word: 'كرسيه', hint: 'بتقعد عليها' },
];

const CAPITALS = [
  { country: 'مصر', capital: 'القاهرة' },
  { country: 'السعودية', capital: 'الرياض' },
  { country: 'الامارات', capital: 'ابوظبي' },
  { country: 'الكويت', capital: 'الكويت' },
  { country: 'قطر', capital: 'الدوحة' },
  { country: 'البحرين', capital: 'المنامة' },
  { country: 'عمان', capital: 'مسقط' },
  { country: 'الاردن', capital: 'عمان' },
  { country: 'المغرب', capital: 'الرباط' },
  { country: 'الجزائر', capital: 'الجزائر' },
  { country: 'تونس', capital: 'تونس' },
  { country: 'ليبيا', capital: 'طرابلس' },
  { country: 'السودان', capital: 'الخرطوم' },
  { country: 'لبنان', capital: 'بيروت' },
  { country: 'سوريا', capital: 'دمشق' },
  { country: 'العراق', capital: 'بغداد' },
  { country: 'فلسطين', capital: 'القدس' },
  { country: 'اليمن', capital: 'صنعاء' },
  { country: 'تركيا', capital: 'انقرة' },
  { country: 'فرنسا', capital: 'باريس' },
  { country: 'ايطاليا', capital: 'روما' },
  { country: 'اسبانيا', capital: 'مدريد' },
  { country: 'المانيا', capital: 'برلين' },
  { country: 'بريطانيا', capital: 'لندن' },
  { country: 'امريكا', capital: 'واشنطن' },
  { country: 'اليابان', capital: 'طوكيو' },
  { country: 'الصين', capital: 'بكين' },
  { country: 'روسيا', capital: 'موسكو' },
  { country: 'الهند', capital: 'نيودلهي' },
  { country: 'كندا', capital: 'اوتاوا' },
  { country: 'البرازيل', capital: 'برازيليا' },
  { country: 'المكسيك', capital: 'مكسيكو سيتي' },
  { country: 'كوريا الجنوبيه', capital: 'سيول' },
  { country: 'ماليزيا', capital: 'كوالالمبور' },
  { country: 'اندونيسيا', capital: 'جاكرتا' },
  { country: 'باكستان', capital: 'اسلام اباد' },
  { country: 'ايران', capital: 'طهران' },
  { country: 'اثيوبيا', capital: 'اديس ابابا' },
  { country: 'كينيا', capital: 'نيروبي' },
  { country: 'نيجيريا', capital: 'ابوجا' },
  { country: 'جنوب افريقيا', capital: 'بريتوريا' },
  { country: 'استراليا', capital: 'كانبرا' },
  { country: 'نيوزيلندا', capital: 'ولينغتون' },
  { country: 'الارجنتين', capital: 'بوينس ايرس' },
  { country: 'تشيلي', capital: 'سانتياغو' },
  { country: 'اليونان', capital: 'اثينا' },
  { country: 'البرتغال', capital: 'لشبونه' },
  { country: 'هولندا', capital: 'امستردام' },
  { country: 'بلجيكا', capital: 'بروكسل' },
  { country: 'السويد', capital: 'ستوكهولم' },
  { country: 'النرويج', capital: 'اوسلو' },
  { country: 'الدنمارك', capital: 'كوبنهاجن' },
  { country: 'سويسرا', capital: 'برن' },
  { country: 'النمسا', capital: 'فيينا' },
  { country: 'بولندا', capital: 'وارسو' },
  { country: 'اوكرانيا', capital: 'كييف' },
  { country: 'ايسلندا', capital: 'ريكيافيك' },
];

const FLAGS = [
  { flag: '🇪🇬', country: 'مصر' },
  { flag: '🇸🇦', country: 'السعودية' },
  { flag: '🇦🇪', country: 'الامارات' },
  { flag: '🇰🇼', country: 'الكويت' },
  { flag: '🇶🇦', country: 'قطر' },
  { flag: '🇧🇭', country: 'البحرين' },
  { flag: '🇴🇲', country: 'عمان' },
  { flag: '🇯🇴', country: 'الاردن' },
  { flag: '🇲🇦', country: 'المغرب' },
  { flag: '🇩🇿', country: 'الجزائر' },
  { flag: '🇹🇳', country: 'تونس' },
  { flag: '🇱🇾', country: 'ليبيا' },
  { flag: '🇸🇩', country: 'السودان' },
  { flag: '🇱🇧', country: 'لبنان' },
  { flag: '🇸🇾', country: 'سوريا' },
  { flag: '🇮🇶', country: 'العراق' },
  { flag: '🇾🇪', country: 'اليمن' },
  { flag: '🇹🇷', country: 'تركيا' },
  { flag: '🇫🇷', country: 'فرنسا' },
  { flag: '🇮🇹', country: 'ايطاليا' },
  { flag: '🇪🇸', country: 'اسبانيا' },
  { flag: '🇩🇪', country: 'المانيا' },
  { flag: '🇬🇧', country: 'بريطانيا' },
  { flag: '🇺🇸', country: 'امريكا' },
  { flag: '🇯🇵', country: 'اليابان' },
  { flag: '🇨🇳', country: 'الصين' },
  { flag: '🇷🇺', country: 'روسيا' },
  { flag: '🇮🇳', country: 'الهند' },
  { flag: '🇨🇦', country: 'كندا' },
  { flag: '🇧🇷', country: 'البرازيل' },
  { flag: '🇲🇽', country: 'المكسيك' },
  { flag: '🇰🇷', country: 'كوريا الجنوبيه' },
  { flag: '🇲🇾', country: 'ماليزيا' },
  { flag: '🇮🇩', country: 'اندونيسيا' },
  { flag: '🇵🇰', country: 'باكستان' },
  { flag: '🇮🇷', country: 'ايران' },
  { flag: '🇪🇹', country: 'اثيوبيا' },
  { flag: '🇰🇪', country: 'كينيا' },
  { flag: '🇳🇬', country: 'نيجيريا' },
  { flag: '🇿🇦', country: 'جنوب افريقيا' },
  { flag: '🇦🇺', country: 'استراليا' },
  { flag: '🇳🇿', country: 'نيوزيلندا' },
  { flag: '🇦🇷', country: 'الارجنتين' },
  { flag: '🇨🇱', country: 'تشيلي' },
  { flag: '🇬🇷', country: 'اليونان' },
  { flag: '🇵🇹', country: 'البرتغال' },
  { flag: '🇳🇱', country: 'هولندا' },
  { flag: '🇧🇪', country: 'بلجيكا' },
  { flag: '🇸🇪', country: 'السويد' },
  { flag: '🇳🇴', country: 'النرويج' },
  { flag: '🇩🇰', country: 'الدنمارك' },
  { flag: '🇨🇭', country: 'سويسرا' },
  { flag: '🇦🇹', country: 'النمسا' },
  { flag: '🇵🇱', country: 'بولندا' },
  { flag: '🇺🇦', country: 'اوكرانيا' },
  { flag: '🇮🇸', country: 'ايسلندا' },
];

const SPY_WORDS = ['قهوه', 'شاي', 'بيتزا', 'شاورما', 'كشري', 'ملعب', 'سينما', 'مدرسه', 'مطار', 'بحر'];

function pick(list, rng = Math.random) {
  return list[Math.floor(rng() * list.length) % list.length];
}

function shuffle(list, rng = Math.random) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Four numeric options around the right answer, never duplicated.
function numberChoices(answer, spread, rng = Math.random) {
  const set = new Set([answer]);
  let guard = 0;
  while (set.size < 4 && guard < 60) {
    guard += 1;
    const delta = Math.floor(rng() * (spread * 2 + 1)) - spread;
    // Never offer a negative option: "-3" would be read as "3" by a typo-prone
    // reader and could be counted as the right answer.
    const candidate = Math.max(0, answer + (delta === 0 ? spread + 1 : delta));
    if (candidate !== answer) set.add(candidate);
  }
  let filler = answer + 1;
  while (set.size < 4) {
    set.add(filler);
    filler += 1;
  }
  return shuffle([...set], rng);
}

function mathQuestion(difficulty, rng = Math.random) {
  const d = ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'easy';
  const max = d === 'hard' ? 60 : d === 'medium' ? 30 : 12;
  const ops = d === 'hard' ? ['+', '-', '*'] : ['+', '-'];
  const a = 1 + Math.floor(rng() * max);
  const b = 1 + Math.floor(rng() * max);
  const op = pick(ops, rng);
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  const answer = op === '+' ? a + b : op === '-' ? hi - lo : a * b;
  return {
    prompt: `${op === '-' ? `${hi} - ${lo}` : `${a} ${op} ${b}`} = ؟`,
    answer,
    kind: 'number',
    choices: numberChoices(answer, d === 'hard' ? 9 : 4, rng),
  };
}

function capitalQuestion(rng = Math.random) {
  const item = pick(CAPITALS, rng);
  const others = shuffle(
    CAPITALS.filter((c) => c.capital !== item.capital).map((c) => c.capital),
    rng,
  ).slice(0, 3);
  return {
    prompt: `عاصمة **${item.country}** ايه؟`,
    answer: item.capital,
    kind: 'text',
    choices: shuffle([item.capital, ...others], rng),
  };
}

function flagQuestion(rng = Math.random) {
  const item = pick(FLAGS, rng);
  const others = shuffle(
    FLAGS.filter((f) => f.country !== item.country).map((f) => f.country),
    rng,
  ).slice(0, 3);
  return {
    prompt: `علم أي دولة ده؟ ${item.flag}`,
    answer: item.country,
    kind: 'text',
    choices: shuffle([item.country, ...others], rng),
  };
}

module.exports = {
  WORDS,
  CAPITALS,
  FLAGS,
  SPY_WORDS,
  pick,
  shuffle,
  numberChoices,
  mathQuestion,
  capitalQuestion,
  flagQuestion,
};

// ---------------------------------------------------------------- batch two

const PHRASES = [
  'الجو حلو النهاردة',
  'يلا نلعب بسرعة',
  'القمر طالع في السما',
  'قهوة الصبح مش بتتفوت',
  'اللي يسبق يكسب',
  'مفيش وقت للكسل',
  'البحر بيريح الأعصاب',
  'شكرا على اللعبة',
];

const MISSING = [
  { q: 'الشمس بتطلع من ___', a: 'الشرق' },
  { q: 'المية بتغلي على ___ درجة', a: '100' },
  { q: 'أطول نهر في العالم هو ___', a: 'النيل' },
  { q: 'عاصمة مصر هي ___', a: 'القاهرة' },
  { q: 'عدد أيام الأسبوع ___', a: 'سبعة' },
  { q: 'بيت النحل اسمه ___', a: 'خلية' },
  { q: 'الطائر اللي مبيقدرش يطير هو ___', a: 'البطريق' },
  { q: 'أكبر كوكب في المجموعة الشمسية هو ___', a: 'المشتري' },
  { q: 'الصلاة بتقبل ___ فروض في اليوم', a: 'خمسة' },
  { q: 'لون السماء في يوم صافي ___', a: 'أزرق' },
];

const LOGOS = [
  { clue: '🍎 فيها قضمة', brand: 'apple', alts: ['ابل', 'أبل', 'آبل'] },
  { clue: '✔️ علامة صح مشهورة على الأحذية', brand: 'nike', alts: ['نايك', 'نايكي'] },
  { clue: '🥤 مشروب غازي أحمر', brand: 'coca cola', alts: ['كوكاكولا', 'كوكا كولا', 'كولا'] },
  { clue: '👟 ثلاث شرط', brand: 'adidas', alts: ['اديداس', 'أديداس'] },
  { clue: '📱 تفاحة مقضومة على موبايل', brand: 'iphone', alts: ['ايفون', 'أيفون'] },
  { clue: '🟩 شعار أخضر لمشروب ساخن', brand: 'starbucks', alts: ['ستاربكس', 'ستار باكس'] },
  { clue: '🔴🐂 مشروب طاقة', brand: 'red bull', alts: ['ريد بُل', 'ريد بول'] },
  { clue: '🎬 فيلم بس أسد بيدور', brand: 'mcdonalds', alts: ['ماكدونالدز', 'ماكدونالدس'] },
  { clue: '🚗 سيارة ألمانية بحلقة', brand: 'bmw', alts: ['بي ام دبليو'] },
  { clue: '🛒 متجر كل حاجة أرخص', brand: 'amazon', alts: ['امازون', 'أمازون'] },
  { clue: '📦 شحن سريع وشعار سهم', brand: 'amazon prime', alts: ['امازون برايم', 'برايم'] },
  { clue: '💬 تطبيق محادثة أخضر', brand: 'whatsapp', alts: ['واتساب', 'واتس اب'] },
];

const EMOJI_QUIZ = [
  { e: '🦁👑', a: 'الأسد الملك', alts: ['الاسد الملك', 'ليون كينج'] },
  { e: '🚢🧊💔', a: 'تايتانيك', alts: ['تيتانيك'] },
  { e: '🕷️🧑‍🦱', a: 'سبايدرمان', alts: ['سبيدرمان', 'الرجل العنكبوت'] },
  { e: '🧙‍♂️⚡', a: 'هاري بوتر', alts: ['هاري بوتر'] },
  { e: '🐼🥋', a: 'كونج فو باندا', alts: ['كونغ فو باندا'] },
  { e: '🍫🏭', a: 'تشارلي ومصنع الشوكولاتة', alts: ['مصنع الشوكولاتة'] },
  { e: '🌍🔥', a: 'الاحتباس الحراري', alts: ['احتباس حراري'] },
  { e: '⏰💣', a: 'قنبلة موقوتة', alts: ['قنبلة موقتة'] },
  { e: '👻🚫', a: 'صائدو الأشباح', alts: ['صائدو الاشباح'] },
  { e: '🐟🔍', a: 'البحث عن نيمو', alts: ['نيمو'] },
];

const TRUE_FALSE = [
  { q: 'الشمس بتطلع من الغرب.', a: false },
  { q: 'المية بتغلي على 100 درجة مئوية.', a: true },
  { q: 'القطة من الزواحف.', a: false },
  { q: 'عدد أيام الأسبوع سبعة.', a: true },
  { q: 'أطول نهر في العالم هو الأمازون.', a: false },
  { q: 'الأسد من الحيوانات اللاحمة.', a: true },
  { q: 'المشتري أصغر كوكب في المجموعة الشمسية.', a: false },
  { q: 'مصر فيها أهرامات.', a: true },
  { q: 'الخفاش طائر من الطيور.', a: false },
  { q: 'الذهب رمزه الكيميائي Au.', a: true },
];

const WHO = [
  {
    name: 'محمد صلاح',
    alts: ['صلاح', 'mohamed salah'],
    hints: ['لاعب كرة قدم مصري', 'بيلعب في ليفربول', 'معروف عند جمهوره بلقب "الملك المصري"'],
  },
  {
    name: 'أم كلثوم',
    alts: ['ام كلثوم', 'كوكب الشرق'],
    hints: ['مغنية مصرية', 'معروفة بلقب "كوكب الشرق"', 'من أشهر أغانيها "أنت عمري"'],
  },
  {
    name: 'ألبرت أينشتاين',
    alts: ['اينشتاين', 'einstein'],
    hints: ['عالم فيزياء', 'صاحب النظرية النسبية', 'أشهر صورة له بشعر أبيض منكوش'],
  },
  {
    name: 'كريستيانو رونالدو',
    alts: ['رونالدو', 'cristiano ronaldo', 'cr7'],
    hints: ['لاعب كرة قدم برتغالي', 'لعب في ريال مدريد ومانشستر يونايتد', 'معروف بـ CR7'],
  },
  {
    name: 'نجيب محفوظ',
    alts: ['naguib mahfouz'],
    hints: ['كاتب مصري', 'أول عربي ياخد نوبل في الأدب', 'صاحب "الثلاثية"'],
  },
  {
    name: 'ليونيل ميسي',
    alts: ['ميسي', 'messi'],
    hints: ['لاعب كرة قدم أرجنتيني', 'لعب سنين في برشلونة', 'كسب كأس العالم 2022'],
  },
  {
    name: 'توماس إديسون',
    alts: ['اديسون', 'edison'],
    hints: ['مخترع أمريكي', 'بيتساب ليه المصباح الكهربائي', 'أسس شركة جنرال إلكتريك'],
  },
  { name: 'فيروز', alts: ['fairuz'], hints: ['مغنية لبنانية', 'صوتها من أشهر الأصوات العربية', 'غنت "لبيروت"'] },
  { name: 'عادل إمام', alts: ['الزعيم'], hints: ['ممثل مصري', 'معروف بلقب "الزعيم"', 'مثل في "مدرسة المشاغبين"'] },
  {
    name: 'مايكل جوردان',
    alts: ['جوردان', 'michael jordan'],
    hints: ['لاعب كرة سلة أمريكي', 'لعب في شيكاغو بولز', 'معروف بعلامة Air Jordan'],
  },
];

const WOODLE_WORDS = [
  'مدرسة',
  'سيارة',
  'طيارة',
  'حاسوب',
  'مفتاح',
  'تفاحة',
  'بحيرة',
  'مدينة',
  'حديقة',
  'ملعقة',
  'طاولة',
  'نافذة',
  'حقيبة',
  'ملابس',
];

const IMPOSTER_PAIRS = [
  { a: 'قهوة', b: 'شاي' },
  { a: 'بحر', b: 'نهر' },
  { a: 'قطة', b: 'كلب' },
  { a: 'طيارة', b: 'قطار' },
  { a: 'بيتزا', b: 'شاورما' },
  { a: 'مدرسة', b: 'جامعة' },
  { a: 'صيف', b: 'شتا' },
  { a: 'قمر', b: 'شمس' },
];

const MEMORY_EMOJI = ['🍎', '🍌', '🍇', '🍓', '🥝', '🍒', '🍑', '🍍'];

module.exports.PHRASES = PHRASES;
module.exports.MISSING = MISSING;
module.exports.LOGOS = LOGOS;
module.exports.EMOJI_QUIZ = EMOJI_QUIZ;
module.exports.TRUE_FALSE = TRUE_FALSE;
module.exports.WHO = WHO;
module.exports.WOODLE_WORDS = WOODLE_WORDS;
module.exports.IMPOSTER_PAIRS = IMPOSTER_PAIRS;
module.exports.MEMORY_EMOJI = MEMORY_EMOJI;
