'use strict';

// The memory board: one player, sixteen buttons, eight pairs. Button-driven,
// so it rides the component path but starts immediately with no lobby.
const data = require('./data');

module.exports = function createBoardGames(api) {
  const { rng = Math.random } = api;

  const memory = {
    code: 'memory',
    name: 'لعبة الذاكرة',
    aliases: ['الذاكره', 'ذاكره', 'memory'],
    mode: 'board',
    start(session) {
      const pool = data.shuffle(data.MEMORY_EMOJI, rng).slice(0, 8);
      const cards = data.shuffle([...pool, ...pool], rng);
      session.state = {
        phase: 'play',
        cards,
        open: [],
        matched: [],
        moves: 0,
        startedAt: api.now(),
      };
      api.sessions.touch(session);
      return api.post(session, memory.render(session));
    },
    render(session) {
      const s = session.state;
      const rows = [];
      for (let r = 0; r < 4; r += 1) {
        const row = new api.ActionRow();
        for (let c = 0; c < 4; c += 1) {
          const i = r * 4 + c;
          const shown = s.matched.includes(i) || s.open.includes(i);
          row.addComponents(
            new api.Button()
              .setCustomId(api.cid(session, 'flip', String(i)))
              .setLabel(shown ? s.cards[i] : '?')
              .setStyle(s.matched.includes(i) ? api.Style.Success : api.Style.Secondary)
              .setDisabled(s.matched.includes(i) || s.open.includes(i) || s.phase !== 'play'),
          );
        }
        rows.push(row);
      }
      return {
        ...api.card({
          title: 'لعبة الذاكرة',
          intro: `اقلع البطاقات وطابق الأزواج. الأزواج: **${s.matched.length / 2}/8** • المحاولات: **${s.moves}**`,
          body: ['اضغط بطاقتين في كل مرة.'],
        }),
        components: rows,
      };
    },
    async onComponent(session, ctx) {
      if (ctx.action !== 'flip' || session.state.phase !== 'play') return false;
      const index = Number(ctx.values[0]);
      const s = session.state;
      if (s.open.length >= 2) return true; // the pair is still being revealed
      if (!Number.isInteger(index) || index < 0 || index > 15) {
        await ctx.ephemeral('بطاقة غلط.');
        return true;
      }
      if (s.matched.includes(index) || s.open.includes(index)) {
        await ctx.ephemeral('البطاقة دي مكشوفة بالفعل.');
        return true;
      }
      if (ctx.userId !== session.ownerId) {
        await ctx.ephemeral('اللعبة دي لصاحبها.');
        return true;
      }
      s.open.push(index);
      if (s.open.length === 2) {
        s.moves += 1;
        const [a, b] = s.open;
        if (s.cards[a] === s.cards[b]) {
          s.matched.push(a, b);
          s.open = [];
          api.sessions.touch(session);
          if (s.matched.length === 16) {
            const result = api.award(session, session.ownerId);
            await api.finish(session, {
              title: 'لعبة الذاكرة — فوز',
              intro: `خلصتها في **${s.moves}** محاولة.`,
              body: [api.rewardLine(result)],
              color: api.colors.success,
            });
            return true;
          }
          await ctx.ack();
          await api.post(session, memory.render(session));
          return true;
        }
        api.sessions.touch(session);
        await ctx.ack();
        await api.post(session, memory.render(session));
        api.schedule(session, 900, async () => {
          s.open = [];
          api.sessions.touch(session);
          await api.post(session, memory.render(session));
        });
        return true;
      }
      api.sessions.touch(session);
      await ctx.ack();
      await api.post(session, memory.render(session));
      return true;
    },
    async onTimeout(session) {
      await api.finish(session, {
        title: 'لعبة الذاكرة — الوقت خلص',
        intro: `وصلت لـ **${session.state.matched.length / 2}/8** أزواج.`,
        body: ['جرب تاني.'],
        color: api.colors.warning,
      });
    },
  };

  return { memory };
};
