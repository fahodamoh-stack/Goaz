'use strict';

// النسخة العربية من نفس المفاتيح الموجودة في en.js.

module.exports = {
  'common.noPermission': 'مش معاك صلاحية للأمر ده!',
  'common.serverOnly': 'الأمر ده بيشتغل جوه سيرفر بس.',

  'gate.lockedTitle': '{feature} مقفولة',
  'gate.freePlan': 'السيرفر ده على الخطة المجانية.',
  'gate.expired': 'اشتراك {plan} للسيرفر ده خلص يوم {date}.',
  'gate.revoked': 'مفتاح السيرفر ده اتلغى.',
  'gate.orphaned': 'مفتاح الترخيص المحفوظ للسيرفر ده مش موجود.',
  'gate.partOf': '{feature} جوه خطة {plan}.',
  'gate.nothingChanged': 'مفيش حاجة اتغيرت: الخطة المجانية شغالة زي ما هي، ومفيش أي بيانات ضاعت.',
  'gate.howToUnlock': 'عشان تفتحها: `/license activate key:<المفتاح>`',
  'gate.seePlans': 'شوف الخطط: `/license plans`',

  'module.offTitle': '{module} متقفلة',
  'module.offBody': 'الإداري يقدر يشغلها تاني بـ `/brand module {module} on`.',

  'brand.title': 'هوية السيرفر',
  'brand.showName': 'الاسم',
  'brand.showFooter': 'الفوتر',
  'brand.showColour': 'لون الرسايل',
  'brand.showLanguage': 'اللغة',
  'brand.showPreset': 'الثيم',
  'brand.showModules': 'الأنظمة',
  'brand.showLocked': 'مقفولة حسب خطتك',
  'brand.showNothingLocked': 'مفيش',
  'brand.saved': 'اتحفظ. هيظهر في أول رسالة جديدة، من غير restart.',
  'brand.reset': 'تم رجوع {section} للافتراضي.',
  'brand.resetAll': 'كل حاجة رجعت للافتراضي.',
  'brand.presetApplied': 'تم تطبيق ثيم **{preset}**. غيّر أي حاجة بعده.',
  'brand.languageSet': 'اللغة بقت **{language}**.',
  'brand.moduleOn': '**{module}** شغالة.',
  'brand.moduleOff': '**{module}** اتقفلت. أوامرها هترد إنها متقفلة.',
  'brand.artworkSaved': 'صورة {kind} اتحفظت. هتستخدم في أول كارت {kind}.',
  'brand.nicknameSet': 'اسمي في السيرفر ده بقى **{nickname}**.',
  'brand.nicknameCleared': 'تم مسح الاسم.',
  'brand.unknownPreset': 'الثيم مش معروف. جرّب واحد من: {list}.',
  'brand.unknownModule': 'النظام مش معروف. جرّب واحد من: {list}.',
  'brand.unknownSection': 'القسم مش معروف. جرّب واحد من: {list}.',
  'brand.badColour': 'اكتب اللون بالشكل `#rrggbb`.',
  'brand.planLocked': '**{module}** محتاجة خطة {plan}. سيرفرك على {current}.',
  'brand.presetsTitle': 'ثيمات جاهزة',
  'brand.presetsBody': 'اختار واحد بـ `/brand preset <الاسم>`، وبعدها عدّل الاسم واللون والفوتر واللغة والأنظمة.',
};
