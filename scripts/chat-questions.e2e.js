// The AI's questions and the two modes, end to end with the real programs (#arc-1435).
// Same environment as chats.e2e.js. Takes about two minutes.
//
// "ran <name>" in the log of the fake AI is the proof that an action happened.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { sleep, until, read, uuid, main } = require("./chats.e2e");

async function proofs(set) {
  const { bridge, call, ok, open, send, stream, chats, fake } = set;
  const { APP_ERRORS } = require("../dist/errors/app-errors");
  const error = (key) => `${APP_ERRORS[key].status} ${APP_ERRORS[key].code}`;
  const log = () => read(path.join(fake, "log.txt")).split("\n");
  const ran = (name) => log().includes(`ran ${name}`);
  const go = (name) => fs.writeFileSync(path.join(fake, name), "");
  const state = async (chat) => (await set.chat(chat)).state;
  const was = (got) =>
    got.body.code ? `${got.status} ${got.body.code}` : got.status;
  const questions = (chat) => {
    const all = set.pcLog(chat);
    const over = new Set(
      all.filter((e) => e.type === "permissionEnd").map((e) => e.requestId),
    );
    return all.filter((e) => e.type === "permission" && !over.has(e.requestId));
  };
  const question = (chat, word) =>
    until(`the question ${word}`, () =>
      questions(chat).find((q) => q.title.includes(word)),
    );
  const option = (q, kind) => q.options.find((o) => o.kind === kind).id;
  const body = (q, kind = "allow_once") => ({
    requestId: q.requestId,
    optionId: option(q, kind),
  });
  const answer = (chat, what, who, headers) =>
    call("POST", `${chats}/${chat}/answer`, what, who, headers);
  const mode = (chat, to, who, headers) =>
    call("POST", `${chats}/${chat}/mode`, { mode: to }, who, headers);
  const check = async (name, fn) => {
    const from = Date.now();
    const seen = await fn();
    console.log(
      `ok ${name} [${((Date.now() - from) / 1000).toFixed(1)} s]\n   ${seen}`,
    );
  };

  await check(
    "1 both AIs ask, name the exact command, and go on after a yes",
    async () => {
      const seen = [];
      for (const ai of ["claude", "codex"]) {
        const chat = await open(ai);
        const browser = await stream(chat);
        assert.deepEqual(
          [(await set.chat(chat)).mode, (await set.chat(chat)).canFull],
          ["normal", true],
        );
        await send(chat, `risky:${ai}1 pieces:1`);
        const q = await question(chat, `${ai}1`);
        assert.equal(q.title, `delete ${ai}1`);
        assert.deepEqual(q.options.map((o) => o.kind).sort(), [
          "allow_once",
          "reject_once",
        ]);
        await until("the page has it", () =>
          browser
            .events()
            .some((e) => e.type === "permission" && e.title === q.title),
        );
        await sleep(1500);
        assert.ok(!ran(`${ai}1`), "it ran before the answer");
        assert.equal(await state(chat), "waiting");
        const from = Date.now();
        assert.equal((await answer(chat, body(q))).status, 201);
        await until("it ran", () => ran(`${ai}1`));
        seen.push(`${ai}: waited, ran ${Date.now() - from} ms after the yes`);
        await until("idle", () => browser.idle());
        const end = browser.events().find((e) => e.type === "permissionEnd");
        assert.deepEqual([end.outcome, end.by], ["allowed", "arc"]);
        browser.close();
      }
      return seen.join("; ");
    },
  );

  await check("2 a yes for one action never allows another one", async () => {
    const chat = await open("claude");
    await send(chat, "both:left,right risky:after pieces:1");
    const left = await question(chat, "left");
    const right = await question(chat, "right");
    const mixed = await answer(chat, {
      requestId: left.requestId,
      optionId: "always",
    });
    assert.ok(mixed.status >= 400, "an option that was not offered");
    await answer(chat, body(left));
    await until("left ran", () => ran("left"));
    await sleep(1000);
    assert.ok(!ran("right"));
    assert.equal(
      was(await answer(chat, body(left))),
      error("CHAT_REFUSED_QUESTION_OVER"),
    );
    await answer(chat, body(right, "reject_once"));
    const after = await question(chat, "after");
    for (const old of [left, right])
      assert.equal(
        was(await answer(chat, body(old))),
        error("CHAT_REFUSED_QUESTION_OVER"),
      );
    await sleep(1000);
    assert.deepEqual([ran("right"), ran("after")], [false, false]);
    const other = await open("claude");
    await send(other, "risky:other pieces:1");
    await question(other, "other");
    assert.equal(
      was(await answer(other, body(after))),
      error("CHAT_REFUSED_QUESTION_OVER"),
    );
    await sleep(500);
    assert.ok(!ran("other") && !ran("after"));
    await ok("POST", `${chats}/${other}/stop`);
    await answer(chat, body(after, "reject_once"));
    return "two questions at once: only the allowed one ran; its id, a second answer, an option not offered and the id of another chat were refused";
  });

  await check("3 two answers at the same moment: one counts", async () => {
    for (let i = 0; i < 5; i++) {
      const chat = await open("claude");
      await send(chat, `risky:race${i} pieces:1`);
      const q = await question(chat, `race${i}`);
      const [no, yes] = await Promise.all([
        answer(chat, body(q, "reject_once")),
        answer(chat, body(q)),
      ]);
      assert.deepEqual([no.status, yes.status].sort(), [201, 409]);
      await until("idle", async () => (await state(chat)) === "idle");
      assert.equal(ran(`race${i}`), yes.status === 201);
    }
    return "5 races: one 201 and one 409 each, and the action followed the 201";
  });

  await check(
    "4 a stranger, an administrator, a chat and an AI cannot answer or change the mode",
    async () => {
      const chat = await open("claude");
      await send(chat, "risky:guarded pieces:1");
      const q = await question(chat, "guarded");
      for (const who of ["stranger", "admin"]) {
        assert.equal(
          was(await answer(chat, body(q), who)),
          error("CONTROL_NOT_FOUND"),
        );
        assert.equal(
          was(await mode(chat, "full", who)),
          error("CONTROL_NOT_FOUND"),
        );
      }
      assert.equal((await answer(chat, body(q), null)).status, 401);
      const origin = process.env.CORS_ORIGIN ?? "http://localhost:5173";
      for (const headers of [
        {},
        { Origin: "https://evil.example" },
        { Origin: origin, "X-Arc-Source": "mcp" },
      ]) {
        assert.equal(
          was(await answer(chat, body(q), "owner", headers)),
          error("NEED_PERSON_ONLY"),
        );
        assert.equal(
          was(await mode(chat, "full", "owner", headers)),
          error("NEED_PERSON_ONLY"),
        );
      }
      await sleep(1000);
      assert.ok(!ran("guarded"));
      assert.deepEqual(
        [await state(chat), (await set.chat(chat)).mode],
        ["waiting", "normal"],
      );
      await ok("POST", `${chats}/${chat}/stop`);
      assert.equal(
        was(await answer(chat, body(q))),
        error("CHAT_REFUSED_QUESTION_OVER"),
      );
      assert.ok(!ran("guarded"));
      return "404 stranger and administrator, 401 no token, 403 no page, other page and MCP; still waiting, normal; Stop ended the question";
    },
  );

  await check("5 a lost connection and a late answer", async () => {
    const chat = await open("claude");
    await send(chat, "risky:late pieces:1");
    const q = await question(chat, "late");
    bridge.cut();
    await until(
      "the relay knows",
      async () => (await call("GET", chats)).status === 503,
    );
    assert.equal(was(await answer(chat, body(q))), error("CHAT_PC_OFFLINE"));
    assert.equal(was(await mode(chat, "full")), error("CHAT_PC_OFFLINE"));
    await bridge.restore();
    await set.online();
    for (const request of [
      { op: "answer", chatId: chat, ...body(q) },
      { op: "mode", chatId: chat, mode: "full" },
    ]) {
      const id = uuid();
      bridge.order({ Chat: { id, sent_at: Date.now() - 61_000, request } });
      const reply = await until("the reply", () =>
        bridge.said.find((l) => l.includes(id)),
      );
      assert.equal(JSON.parse(reply).ChatReply.payload.code, "too_old");
    }
    await sleep(3000);
    assert.ok(!ran("late"));
    assert.deepEqual(
      [await state(chat), (await set.chat(chat)).mode],
      ["waiting", "normal"],
    );
    await answer(chat, body(q));
    await until("it ran", () => ran("late"));
    return "offline 503 and nothing ran later; 61 s old answer and mode: too_old; the same question could still be answered after";
  });

  await check("6 full is for one chat, and off asks again", async () => {
    const seen = [];
    for (const ai of ["claude", "codex"]) {
      const full = await open(ai);
      const normal = await open(ai);
      assert.equal((await mode(full, "full")).body.chat.mode, "full");
      await send(full, `risky:${ai}f1 risky:${ai}f2 pieces:1`);
      await until("idle", async () => (await state(full)) === "idle");
      assert.ok(ran(`${ai}f1`) && ran(`${ai}f2`));
      assert.ok(!set.pcLog(full).some((e) => e.type === "permission"));
      await send(normal, `risky:${ai}n pieces:1`);
      await question(normal, `${ai}n`);
      const fresh = await open(ai);
      assert.deepEqual(
        [(await set.chat(normal)).mode, (await set.chat(fresh)).mode],
        ["normal", "normal"],
      );
      await sleep(500);
      assert.ok(!ran(`${ai}n`));
      await ok("POST", `${chats}/${normal}/stop`);
      // Off in the middle of an answer.
      await send(full, `wait:${ai}go risky:${ai}f3 pieces:1`);
      await until("works", async () => (await state(full)) === "working");
      await sleep(500);
      assert.equal((await mode(full, "normal")).body.chat.mode, "normal");
      go(`${ai}go`);
      if (ai === "claude") await question(full, "f3");
      else
        await until("stopped", async () => (await state(full)) === "stopped");
      await sleep(1000);
      assert.ok(!ran(`${ai}f3`));
      if (ai === "claude") await ok("POST", `${chats}/${full}/stop`);
      await send(full, `risky:${ai}f4 pieces:1`);
      await question(full, `${ai}f4`);
      await ok("POST", `${chats}/${full}/stop`);
      await sleep(300);
      assert.ok(!ran(`${ai}f4`));
      seen.push(
        `${ai}: no question in full, off ${ai === "claude" ? "asked at the next step" : "stopped the answer"}, the next message asked`,
      );
    }
    return seen.join("; ");
  });

  await check(
    "7 full never lifts Stop, Pause, the switch or the allowed project",
    async () => {
      const seen = [];
      const ways = {
        stop: [(chat) => ok("POST", `${chats}/${chat}/stop`), () => {}],
        pause: [
          () => bridge.order({ SetPause: { on: true } }),
          () => bridge.order({ SetPause: { on: false } }),
        ],
        switch: [
          () => bridge.order({ Chats: { order: { Switch: { on: false } } } }),
          () => bridge.order({ Chats: { order: { Switch: { on: true } } } }),
        ],
      };
      for (const [name, [end, undo]] of Object.entries(ways)) {
        const chat = await open("claude");
        await mode(chat, "full");
        await send(chat, `wait:${name}go risky:${name}f pieces:1`);
        await until("works", () => set.pcLog(chat).at(-1).state === "working");
        await end(chat);
        await until(
          "stopped",
          () => set.pcLog(chat).at(-1).state === "stopped",
        );
        go(`${name}go`);
        if (name !== "stop")
          assert.ok(
            (
              await call("POST", `${chats}/${chat}/messages`, {
                messageId: uuid(),
                text: "risky:no",
              })
            ).status >= 400,
          );
        await sleep(500);
        assert.ok(!ran(`${name}f`) && !ran("no"));
        undo();
        await until(
          "back",
          async () => (await call("GET", chats)).status === 200,
        );
        seen.push(name);
      }
      assert.equal(
        was(
          await call("POST", chats, {
            chatId: uuid(),
            project: "ide",
            ai: "claude",
          }),
        ),
        error("CHAT_REFUSED_PROJECT_NOT_ALLOWED"),
      );
      return `${seen.join(", ")} ended a chat in full mode; a project that is not allowed stays closed`;
    },
  );
}

main(proofs);
