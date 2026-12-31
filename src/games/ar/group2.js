'use strict';

// Group games, part two: mafia, spy, imposter, auction and hide. Same state
// machine contract as group.js (start / onComponent / onTimeout); secrets are
// handed out through ephemeral replies so the channel cannot see them.
const data = require('./data');

function mention(id) {
  return `<@${id}>`;
}

function nameOf(session, id) {
  return (session.names && session.names[id]) || mention(id);
}

function tally(votes, candidates) {
  const counts = {};
  for (const id of candidates) counts[id] = 0;
  for (const target of Object.values(votes)) {
    if (target in counts) counts[target] += 1;
  }
  const best = Math.max(0, ...Object.values(counts));
  if (!best) return null;
  const top = Object.keys(counts).filter((id) => counts[id] === best);
  return { top, counts };
}

module.exports = function createGroupGamesTwo(api) {
  const { rng = Math.random } = api;

  // ---------------------------------------------------------------- mafia
  const mafia = {
    code: 'mafia',
    name: 'المافيا',
    aliases: ['مافيا', 'mafia'],
    minPlayers: 4,
    maxPlayers: 15,
    lobbyText:
      'مافيا وطبيب ومواطنين. المافيا بتختار ضحية بالليل، والطبيب بينقذ واحد، وبالنهار الكل بيصوّت. المواطنين يكسبوا لو طلعوا المافيا.',
    async start(session) {
      const players = data.shuffle(session.players, rng);
      const mafiaCount = players.length >= 8 ? 2 : 1;
      const roles = {};
      players.slice(0, mafiaCount).forEach((id) => {
        roles[id] = 'mafia';
      });
      roles[players[mafiaCount]] = 'doctor';
      players.slice(mafiaCount + 1).forEach((id) => {
        roles[id] = 'citizen';
      });
      session.state = {
        phase: 'reveal',
        roles,
        alive: players.slice(),
        round: 1,
        night: {},
        votes: {},
        revealed: [],
      };
      api.sessions.touch(session);
      const row = new api.ActionRow().addComponents(
        new api.Button().setCustomId(api.cid(session, 'role')).setLabel('شوف دورك').setStyle(api.Style.Primary),
      );
      await api.post(session, {
        ...api.card({
          title: 'المافيا',
          intro: `بدأت اللعبة بـ **${players.length}** لاعبين.`,
          body: ['اضغط "شوف دورك" — الرسالة بتظهر لك لوحدك.', 'الليل بعد 25 ثانية.'],
        }),
        components: [row],
      });
      api.schedule(session, 25000, () => beginNight(session));
    },
    async onComponent(session, ctx) {
      const state = session.state;
      if (ctx.action === 'role') {
        const role = state.roles[ctx.userId];
        const text =
          role === 'mafia'
            ? 'أنت من **المافيا** 🔪 — اختار ضحية كل ليلة وداروا على نفسكم.'
            : role === 'doctor'
              ? 'أنت **الطبيب** 💉 — تنقذ لاعب كل ليلة.'
              : 'أنت **مواطن** 🧑‍🌾 — صوت بالنهار عشان تطلع المافيا.';
        await ctx.ephemeral(text);
        return true;
      }
      if (ctx.action === 'kill' || ctx.action === 'save') {
        const wanted = ctx.action === 'kill' ? 'mafia' : 'doctor';
        if (state.roles[ctx.userId] !== wanted) {
          await ctx.ephemeral('مش دورك في ده.');
          return true;
        }
        const menu = new api.SelectMenu()
          .setCustomId(api.cid(session, wanted === 'mafia' ? 'killpick' : 'savepick'))
          .setPlaceholder(wanted === 'mafia' ? 'اختار الضحية' : 'اختار اللي تنقذه')
          .addOptions(
            state.alive
              .filter((id) => id !== ctx.userId)
              .slice(0, 24)
              .map((id) => new api.SelectOption().setLabel(nameOf(session, id)).setValue(id)),
          );
        await ctx.ephemeralMenu(menu);
        return true;
      }
      if (ctx.action === 'killpick' || ctx.action === 'savepick') {
        const role = state.roles[ctx.userId];
        const wanted = ctx.action === 'killpick' ? 'mafia' : 'doctor';
        if (role !== wanted) {
          await ctx.ephemeral('مش دورك في ده.');
          return true;
        }
        const target = String(ctx.values[0] || '');
        if (!state.alive.includes(target) || target === ctx.userId) {
          await ctx.ephemeral('اختار لاعب موجود.');
          return true;
        }
        state.night[wanted === 'mafia' ? 'kill' : 'save'] = target;
        api.sessions.touch(session);
        await ctx.ephemeral(wanted === 'mafia' ? 'تم اختيار الضحية.' : 'تم اختيار اللي هتنقذه.');
        if (state.night.kill && state.night.save) await resolveNight(session);
        return true;
      }
      if (ctx.action === 'vote') {
        if (!state.alive.includes(ctx.userId)) {
          await ctx.ephemeral('أنت خارج اللعبة.');
          return true;
        }
        state.votes[ctx.userId] = String(ctx.values[0] || '');
        api.sessions.touch(session);
        await ctx.ephemeral('تم تسجيل صوتك.');
        if (Object.keys(state.votes).length >= state.alive.length) await resolveVote(session);
        return true;
      }
      return false;
    },
    async onTimeout(session) {
      if (session.state.phase === 'reveal') return beginNight(session);
      if (session.state.phase === 'night') return resolveNight(session, true);
      if (session.state.phase === 'day') return resolveVote(session, true);
      return null;
    },
  };

  async function beginNight(session) {
    if (session.status !== 'active') return;
    const state = session.state;
    if (!state.alive.some((id) => state.roles[id] === 'mafia')) return finishTown(session);
    state.phase = 'night';
    state.night = {};
    state.votes = {};
    api.sessions.touch(session);
    const row = new api.ActionRow().addComponents(
      new api.Button().setCustomId(api.cid(session, 'kill')).setLabel('اختيار المافيا').setStyle(api.Style.Danger),
      new api.Button().setCustomId(api.cid(session, 'save')).setLabel('إنقاذ الطبيب').setStyle(api.Style.Success),
    );
    await api.post(session, {
      ...api.card({
        title: 'المافيا',
        intro: `الليلة ${state.round}.`,
        body: [
          'المافيا تختار ضحية، والطبيب يختار واحد ينقذه.',
          `اللاعبين: ${state.alive.map((id) => mention(id)).join('، ')}`,
          'بعد 30 ثانية يطلع الفجر.',
        ],
      }),
      components: [row],
    });
    api.schedule(session, 30000, () => mafia.onTimeout(session));
  }

  async function resolveNight(session, timedOut = false) {
    if (session.status !== 'active' || session.state.phase !== 'night') return;
    const state = session.state;
    const kill = state.night.kill;
    const save = state.night.save;
    let text;
    if (kill && save === kill) {
      text = `الطبيب أنقذ ${mention(kill)} في اللحظة الأخيرة.`;
    } else if (kill) {
      state.alive = state.alive.filter((id) => id !== kill);
      state.revealed.push(kill);
      text = `${mention(kill)} اتقتل بالليل.`;
    } else {
      text = timedOut ? 'المافيا ماختارتش حد، وعدّى الليل بهدوء.' : 'محدش مات الليلة.';
    }
    await api.post(session, api.card({ title: 'المافيا', intro: 'طلع الفجر.', body: [text] }));
    if (await checkEnd(session)) return;
    await beginDay(session);
  }

  async function beginDay(session) {
    if (session.status !== 'active') return;
    const state = session.state;
    state.phase = 'day';
    state.votes = {};
    api.sessions.touch(session);
    const menu = new api.SelectMenu()
      .setCustomId(api.cid(session, 'vote'))
      .setPlaceholder('اختار مين تطلع')
      .addOptions(
        state.alive.slice(0, 24).map((id) => new api.SelectOption().setLabel(nameOf(session, id)).setValue(id)),
      );
    await api.post(session, {
      ...api.card({
        title: 'المافيا',
        intro: `النهار ${state.round} — مين المافيا؟`,
        body: [`فاضل **${state.alive.length}** لاعبين.`, 'صوّتوا خلال 30 ثانية.'],
      }),
      components: [new api.ActionRow().addComponents(menu)],
    });
    api.schedule(session, 30000, () => mafia.onTimeout(session));
  }

  async function resolveVote(session, timedOut = false) {
    if (session.status !== 'active' || session.state.phase !== 'day') return;
    const state = session.state;
    const result = tally(state.votes, state.alive);
    let text;
    if (!result) {
      text = timedOut ? 'محدش صوّت، وعدّى النهار.' : 'الأصوات متعادلة، ومحدش طلع.';
    } else if (result.top.length === 1) {
      const out = result.top[0];
      state.alive = state.alive.filter((id) => id !== out);
      state.revealed.push(out);
      const role = state.roles[out];
      text = `${mention(out)} طلع بأغلبية الأصوات وكان **${role === 'mafia' ? 'مافيا' : role === 'doctor' ? 'طبيب' : 'مواطن'}**.`;
    } else {
      text = `الأصوات اتقسمت بين ${result.top.map((id) => mention(id)).join(' و ')} ومحدش طلع.`;
    }
    state.round += 1;
    await api.post(session, api.card({ title: 'المافيا', intro: 'نتيجة التصويت', body: [text] }));
    if (await checkEnd(session)) return;
    await beginNight(session);
  }

  async function checkEnd(session) {
    const state = session.state;
    const mafiaAlive = state.alive.filter((id) => state.roles[id] === 'mafia');
    const others = state.alive.length - mafiaAlive.length;
    if (!mafiaAlive.length) {
      await finishTown(session);
      return true;
    }
    if (mafiaAlive.length >= others) {
      await finishMafia(session, mafiaAlive);
      return true;
    }
    return false;
  }

  async function finishTown(session) {
    const state = session.state;
    const winners = state.alive.filter((id) => state.roles[id] !== 'mafia');
    const result = api.awardMany(session, winners);
    await api.finish(session, {
      title: 'المافيا — كسب المواطنين',
      intro: 'المافيا اتطلعت من اللعبة.',
      body: [`الفايزين: ${winners.map((id) => mention(id)).join('، ')}`, api.rewardLine(result)],
      color: api.colors.success,
    });
  }

  async function finishMafia(session, mafiaAlive) {
    const result = api.awardMany(session, mafiaAlive);
    await api.finish(session, {
      title: 'المافيا — كسبت المافيا',
      intro: 'المافيا بقت أكتر من الباقي.',
      body: [`المافيا: ${mafiaAlive.map((id) => mention(id)).join('، ')}`, api.rewardLine(result)],
      color: api.colors.error,
    });
  }

  // ------------------------------------------------------- spy / imposter
  function secretGame({ code, name, aliases, minPlayers, intro, build }) {
    const game = {
      code,
      name,
      aliases,
      minPlayers,
      maxPlayers: 12,
      lobbyText: intro,
      async start(session) {
        const secrets = build(session);
        session.state = { phase: 'reveal', ...secrets, votes: {} };
        api.sessions.touch(session);
        const row = new api.ActionRow().addComponents(
          new api.Button()
            .setCustomId(api.cid(session, 'secret'))
            .setLabel('شوف اللي وصلك')
            .setStyle(api.Style.Primary),
        );
        await api.post(session, {
          ...api.card({
            title: name,
            intro: `بدأت بـ **${session.players.length}** لاعبين.`,
            body: ['اضغط الزرار — اللي وصلك بيظهر لك لوحدك.', 'التصويت بعد 25 ثانية.'],
          }),
          components: [row],
        });
        api.schedule(session, 25000, () => beginVote(session));
      },
      async onComponent(session, ctx) {
        if (ctx.action === 'secret') {
          await ctx.ephemeral(session.state.secrets[ctx.userId] || 'مفيش حاجة وصلك.');
          return true;
        }
        if (ctx.action === 'vote') {
          if (session.state.phase !== 'vote') {
            await ctx.ephemeral('التصويت لسه مبدأش.');
            return true;
          }
          if (!session.players.includes(ctx.userId)) {
            await ctx.ephemeral('أنت مش في اللعبة.');
            return true;
          }
          session.state.votes[ctx.userId] = String(ctx.values[0] || '');
          api.sessions.touch(session);
          await ctx.ephemeral('تم تسجيل صوتك.');
          if (Object.keys(session.state.votes).length >= session.players.length) await resolveVote(session);
          return true;
        }
        return false;
      },
      async onTimeout(session) {
        if (session.state.phase === 'reveal') return beginVote(session);
        if (session.state.phase === 'vote') return resolveVote(session, true);
        return null;
      },
    };

    async function beginVote(session) {
      if (session.status !== 'active') return;
      session.state.phase = 'vote';
      session.state.votes = {};
      api.sessions.touch(session);
      const menu = new api.SelectMenu()
        .setCustomId(api.cid(session, 'vote'))
        .setPlaceholder('مين المشتبه فيه؟')
        .addOptions(
          session.players.slice(0, 24).map((id) => new api.SelectOption().setLabel(nameOf(session, id)).setValue(id)),
        );
      await api.post(session, {
        ...api.card({
          title: name,
          intro: 'وقت التصويت.',
          body: ['كل واحد يصوّت على المشتبه فيه.', '30 ثانية وبعدها تطلع النتيجة.'],
        }),
        components: [new api.ActionRow().addComponents(menu)],
      });
      api.schedule(session, 30000, () => game.onTimeout(session));
    }

    async function resolveVote(session, timedOut = false) {
      if (session.status !== 'active' || session.state.phase !== 'vote') return;
      const state = session.state;
      const result = tally(state.votes, session.players);
      const caught = Boolean(result && result.top.length === 1 && result.top[0] === state.culprit);
      const winners = caught ? session.players.filter((id) => id !== state.culprit) : [state.culprit];
      const points = api.awardMany(session, winners);
      const verdict = caught
        ? `${mention(state.culprit)} كان هو! الفريق كسب.`
        : timedOut && !result
          ? `${mention(state.culprit)} نجا لأن محدش صوّت.`
          : `${mention(state.culprit)} نجا من التصويت.`;
      await api.finish(session, {
        title: `${name} — ${caught ? 'الفريق كسب' : 'نجا المشتبه فيه'}`,
        intro: verdict,
        body: [state.reveal, '', `الفايزين: ${winners.map((id) => mention(id)).join('، ')}`, api.rewardLine(points)],
        color: caught ? api.colors.success : api.colors.error,
      });
    }

    return game;
  }

  const spy = secretGame({
    code: 'spy',
    name: 'الجاسوس',
    aliases: ['جاسوس', 'spy'],
    minPlayers: 3,
    intro: 'الكل يعرف الكلمة إلا واحد — الجاسوس. اتكلموا من غير ما تقولوها صريح، وصوّتوا على الجاسوس.',
    build(session) {
      const culprit = data.pick(session.players, rng);
      const word = data.pick(data.SPY_WORDS, rng);
      const secrets = {};
      for (const id of session.players) {
        secrets[id] =
          id === culprit ? '🕵️ أنت **الجاسوس**. مفيش كلمة معاك — اسمع كلامهم وخمنها.' : `الكلمة: **${word}**`;
      }
      return { culprit, secrets, reveal: `الكلمة كانت **${word}**، والجاسوس كان ${mention(culprit)}.` };
    },
  });

  const imposter = secretGame({
    code: 'imposter',
    name: 'المحتال',
    aliases: ['محتال', 'imposter'],
    minPlayers: 3,
    intro: 'الكل وصله نفس السؤال إلا واحد وصله سؤال مختلف. اتكلموا عن إجاباتكم وصوّتوا على المحتال.',
    build(session) {
      const culprit = data.pick(session.players, rng);
      const pair = data.pick(data.IMPOSTER_PAIRS, rng);
      const secrets = {};
      for (const id of session.players) {
        secrets[id] = id === culprit ? `سؤالك: **${pair.b}**` : `سؤالك: **${pair.a}**`;
      }
      return {
        culprit,
        secrets,
        reveal: `الأسئلة كانت **${pair.a}** للكل و **${pair.b}** للمحتال، والمحتال كان ${mention(culprit)}.`,
      };
    },
  });

  // ---------------------------------------------------------------- auction
  const auction = {
    code: 'auction',
    name: 'المزاد',
    aliases: ['مزاد', 'auction'],
    minPlayers: 2,
    maxPlayers: 10,
    lobbyText: 'صندوق فيه كنز أو فخ. زايد بذكاء — اللي يكسب المزاد يفتح الصندوق ويشوف.',
    async start(session) {
      const chips = {};
      for (const id of session.players) chips[id] = 100;
      session.state = {
        phase: 'bid',
        box: data.pick(['treasure', 'trap', 'empty'], rng),
        chips,
        high: 0,
        highBidder: null,
        passed: [],
        round: 1,
      };
      api.sessions.touch(session);
      await auction.post(session);
      api.schedule(session, 15000, () => auction.close(session));
    },
    async post(session) {
      const s = session.state;
      const row = new api.ActionRow().addComponents(
        new api.Button()
          .setCustomId(api.cid(session, 'bid', '10'))
          .setLabel('+10')
          .setStyle(api.Style.Secondary),
        new api.Button()
          .setCustomId(api.cid(session, 'bid', '25'))
          .setLabel('+25')
          .setStyle(api.Style.Secondary),
        new api.Button().setCustomId(api.cid(session, 'pass')).setLabel('انسحب').setStyle(api.Style.Danger),
      );
      const body = [
        s.highBidder ? `أعلى مزايدة: **${s.high}** من ${mention(s.highBidder)}` : 'مفيش مزايدات لسه.',
        `اللي انسحبوا: ${s.passed.length ? s.passed.map((id) => mention(id)).join('، ') : 'محدش'}`,
        'باقي 15 ثانية على قفل المزاد.',
      ];
      await api.post(session, {
        ...api.card({ title: 'المزاد', intro: 'صندوق مقفول — كنز ولا فخ؟', body }),
        components: [row],
      });
    },
    async onComponent(session, ctx) {
      const s = session.state;
      if (s.phase !== 'bid') return false;
      if (!session.players.includes(ctx.userId)) {
        await ctx.ephemeral('أنت مش في المزاد.');
        return true;
      }
      if (s.passed.includes(ctx.userId)) {
        await ctx.ephemeral('أنت انسحبت من المزاد.');
        return true;
      }
      if (ctx.action === 'pass') {
        s.passed.push(ctx.userId);
        api.sessions.touch(session);
        await ctx.ack();
        if (s.passed.length >= session.players.length) return auction.close(session);
        await auction.post(session);
        return true;
      }
      if (ctx.action !== 'bid') return false;
      const step = Number(ctx.values[0]) || 0;
      const next = s.high + step;
      if (next > s.chips[ctx.userId]) {
        await ctx.ephemeral(`معاك **${s.chips[ctx.userId]}** بس.`);
        return true;
      }
      s.high = next;
      s.highBidder = ctx.userId;
      api.sessions.touch(session);
      await ctx.ack();
      await auction.post(session);
      return true;
    },
    async close(session) {
      if (session.status !== 'active' || session.state.phase !== 'bid') return;
      const s = session.state;
      s.phase = 'done';
      if (!s.highBidder) {
        await api.finish(session, {
          title: 'المزاد — خلص',
          intro: 'محدش زايد على الصندوق.',
          body: [`الصندوق كان فيه: **${s.box === 'treasure' ? 'كنز' : s.box === 'trap' ? 'فخ' : 'الهوا'}**`],
          color: api.colors.warning,
        });
        return;
      }
      if (s.box === 'treasure') {
        const result = api.award(session, s.highBidder);
        await api.finish(session, {
          title: 'المزاد — كنز',
          intro: `${mention(s.highBidder)} كسب الصندوق بـ **${s.high}** وهو كان فيه كنز.`,
          body: [api.rewardLine(result)],
          color: api.colors.success,
        });
        return;
      }
      await api.finish(session, {
        title: `المزاد — ${s.box === 'trap' ? 'فخ' : 'صندوق فاضي'}`,
        intro: `${mention(s.highBidder)} دفع **${s.high}** وفتح الصندوق.`,
        body: [s.box === 'trap' ? 'الصندوق كان فخ — مفيش نقاط النهاردة.' : 'الصندوق كان فاضي.'],
        color: api.colors.warning,
      });
    },
    async onTimeout(session) {
      return auction.close(session);
    },
  };

  // ---------------------------------------------------------------- hide
  const hide = {
    code: 'hide',
    name: 'الاختباء',
    aliases: ['اختباء', 'اختبي', 'hide'],
    minPlayers: 2,
    maxPlayers: 8,
    lobbyText: 'كل واحد يختار رقم سري ويختبئ وراه. بالدور، دوّر على رقم حد تاني — اللي ينكشف يطلع.',
    async start(session) {
      session.state = { phase: 'pick', hidden: {}, alive: [], found: [], searched: [], turn: null, round: 1 };
      api.sessions.touch(session);
      const row = new api.ActionRow().addComponents(
        new api.Button().setCustomId(api.cid(session, 'pick')).setLabel('اختار رقمك').setStyle(api.Style.Primary),
      );
      await api.post(session, {
        ...api.card({
          title: 'الاختباء',
          intro: 'اختاروا أرقامكم من غير ما حد يشوف.',
          body: ['كل واحد يضغط "اختار رقمك" ويختار رقم من 1 لـ 9.', 'البحث يبدأ بعد 30 ثانية.'],
        }),
        components: [row],
      });
      api.schedule(session, 30000, () => beginSearch(session));
    },
    async onComponent(session, ctx) {
      const s = session.state;
      if (ctx.action === 'pick') {
        if (!session.players.includes(ctx.userId)) {
          await ctx.ephemeral('أنت مش في اللعبة.');
          return true;
        }
        if (s.hidden[ctx.userId]) {
          await ctx.ephemeral('انت اختارت رقم بالفعل.');
          return true;
        }
        const menu = new api.SelectMenu()
          .setCustomId(api.cid(session, 'picknum'))
          .setPlaceholder('اختار رقمك السري')
          .addOptions(
            Array.from({ length: 9 }, (_, i) => new api.SelectOption().setLabel(String(i + 1)).setValue(String(i + 1))),
          );
        await ctx.ephemeralMenu(menu);
        return true;
      }
      if (ctx.action === 'picknum') {
        const value = Number(ctx.values[0]);
        if (s.hidden[ctx.userId]) {
          await ctx.ephemeral('انت اختارت رقم بالفعل.');
          return true;
        }
        const taken = Object.entries(s.hidden).find(([id, n]) => n === value && id !== ctx.userId);
        if (taken) {
          await ctx.ephemeral('الرقم ده محجوز، اختار تاني.');
          return true;
        }
        s.hidden[ctx.userId] = value;
        api.sessions.touch(session);
        await ctx.ephemeral(`اتخبيت ورا الرقم **${value}**.`);
        if (Object.keys(s.hidden).length >= session.players.length) await beginSearch(session);
        return true;
      }
      if (ctx.action === 'search') {
        if (ctx.userId !== s.turn) {
          await ctx.ephemeral('مش دورك.');
          return true;
        }
        const value = Number(ctx.values[0]);
        const owner = Object.entries(s.hidden).find(([id, n]) => n === value && id !== ctx.userId);
        if (!s.searched.includes(value)) s.searched.push(value);
        await ctx.ack();
        let line;
        if (owner) {
          const [target] = owner;
          delete s.hidden[target];
          s.found.push(target);
          s.alive = s.alive.filter((id) => id !== target);
          line = `الرقم **${value}** كان مختبئ وراه ${mention(target)} — طلع من اللعبة. فاضل **${s.alive.length}**.`;
        } else {
          line = `الرقم **${value}** فاضي.`;
        }
        if (s.alive.length <= 1) {
          await api.post(session, api.card({ title: 'الاختباء', body: [line] }));
          return finishHide(session);
        }
        nextTurn(session);
        api.sessions.touch(session);
        await api.post(session, {
          ...api.card({ title: 'الاختباء', intro: line, body: [`دور ${mention(s.turn)} — اختار رقم تدور فيه.`] }),
          ...hide.board(session),
        });
        api.schedule(session, 30000, () => hide.onTimeout(session));
        return true;
      }
      return false;
    },
    board(session) {
      const s = session.state;
      const rows = [];
      for (let r = 0; r < 3; r += 1) {
        const row = new api.ActionRow();
        for (let c = 0; c < 3; c += 1) {
          const n = r * 3 + c + 1;
          row.addComponents(
            new api.Button()
              .setCustomId(api.cid(session, 'search', String(n)))
              .setLabel(String(n))
              .setStyle(s.searched.includes(n) ? api.Style.Danger : api.Style.Secondary)
              .setDisabled(s.phase !== 'search'),
          );
        }
        rows.push(row);
      }
      return { components: rows };
    },
    async onTimeout(session) {
      const s = session.state;
      if (s.phase === 'pick') return beginSearch(session);
      if (s.phase !== 'search') return null;
      const options = Object.entries(s.hidden)
        .filter(([id]) => id !== s.turn)
        .map(([, n]) => n);
      const value = options.length ? data.pick(options, rng) : null;
      if (!value) return finishHide(session);
      if (!s.searched.includes(value)) s.searched.push(value);
      const owner = Object.entries(s.hidden).find(([, n]) => n === value);
      if (owner) {
        delete s.hidden[owner[0]];
        s.found.push(owner[0]);
        s.alive = s.alive.filter((id) => id !== owner[0]);
      }
      await api.post(session, {
        ...api.card({
          title: 'الاختباء',
          intro: `الوقت خلص على ${mention(s.turn)}، فالبوت دور على الرقم **${value}**.`,
          body: [owner ? `${mention(owner[0])} انكشف.` : 'مفيش حد ورا الرقم ده.'],
        }),
      });
      if (s.alive.length <= 1) return finishHide(session);
      nextTurn(session);
      api.sessions.touch(session);
      await api.post(session, {
        ...api.card({ title: 'الاختباء', intro: `دور ${mention(s.turn)}.`, body: ['اختار رقم تدور فيه.'] }),
        ...hide.board(session),
      });
      api.schedule(session, 30000, () => hide.onTimeout(session));
    },
  };

  async function beginSearch(session) {
    if (session.status !== 'active') return;
    const s = session.state;
    if (s.phase !== 'pick') return;
    s.alive = Object.keys(s.hidden);
    if (s.alive.length < 2) {
      s.phase = 'done';
      await api.finish(session, {
        title: 'الاختباء — خلص',
        intro: 'أقل من اتنين اختاروا رقم، فمفيش لعبة.',
        body: ['اكتبوا الأمر تاني وجربوا.'],
        color: api.colors.warning,
      });
      return;
    }
    s.phase = 'search';
    s.turn = s.alive[0];
    api.sessions.touch(session);
    await api.post(session, {
      ...api.card({
        title: 'الاختباء',
        intro: `كل واحد اتخبى. دور ${mention(s.turn)}.`,
        body: ['اضغط رقم تدور فيه. لو حد مختبئ وراه يطلع من اللعبة.'],
      }),
      ...hide.board(session),
    });
    api.schedule(session, 30000, () => hide.onTimeout(session));
  }

  function nextTurn(session) {
    const s = session.state;
    if (!s.alive.length) return;
    const index = s.alive.indexOf(s.turn);
    s.turn = s.alive[(index + 1) % s.alive.length];
  }

  async function finishHide(session) {
    const s = session.state;
    s.phase = 'done';
    const winner = s.alive[0];
    if (!winner) {
      await api.finish(session, {
        title: 'الاختباء — خلص',
        intro: 'كل اللاعبين انكشفوا.',
        body: ['جولة تانية؟'],
        color: api.colors.warning,
      });
      return;
    }
    const result = api.award(session, winner);
    await api.finish(session, {
      title: 'الاختباء — فوز',
      intro: `${mention(winner)} فضل مختبئ لآخر لحظة.`,
      body: [api.rewardLine(result)],
      color: api.colors.success,
    });
  }

  return { mafia, spy, imposter, auction, hide };
};
