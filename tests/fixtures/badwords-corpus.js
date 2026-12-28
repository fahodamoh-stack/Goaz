'use strict';

// Labelled messages. true = the filter should act. TEST_WORDS stands in for
// English entries an admin would add; the shipped defaults are Arabic only.
const TEST_WORDS = ['fuck', 'bitch', 'ass', 'shit'];

const bad = {
  'direct insults': [
    'يا خول',
    'انت شرموط',
    'كسمك',
    'يا ابن المتناكة',
    'يلعن دينك',
    'كس أمك يا ولا',
    'you bitch',
    'fuck you',
    'يا لبوة',
    'انتي لبوة',
  ],
  'arabic variants': ['شَرْمُوطَة', 'شرمـــوطة', 'يا شرموطه', 'كس امك', 'وكسمك', 'کسمک', 'يا خوووول', 'كسمممك'],
  'english variants': [
    'FUCK',
    'Fuck You',
    'fuuuuck',
    'ｆｕｃｋ',
    'fu\u200bck',
    'f.u.c.k',
    'f u c k',
    'b1tch',
    '$hit',
    'fu\u0441k',
    '**f**uck',
  ],
  mixed: ['hello يا خول', 'bro كسمك lol', 'يا bitch انت'],
  quoted: ['> fuck you', 'he said "كسمك" to me'],
};

const good = {
  arabic: [
    'صباح الخير يا جماعة',
    'عامل ايه النهاردة',
    'الدين يسر',
    'ديناصور وزبدة وزبون',
    'كسبت الماتش',
    'خالي وأخوالي جايين',
    'هنيك على النجاح',
    'شوفت لبوة في حديقة الحيوان',
    'كسى الثلج الجبل',
    'ز ب',
    'و ل ا',
  ],
  english: [
    'good morning everyone',
    'Galaxy',
    'I love my Samsung GALAXY',
    'galaxyyy',
    'class assassin passed',
    'as I said',
    'Scunthorpe united',
    'shitake mushrooms',
    'I got 100% on 1 test',
    'grab a seat',
    'a s a p',
    'it costs $5',
  ],
  markup: ['<@123456789012345678> hello', '<:ass:123456789012345678>', 'https://example.com/docs/ass-guide'],
  discussion: ['السب ممنوع في السيرفر', 'the word filter blocks insults'],
};

module.exports = { TEST_WORDS, bad, good };
