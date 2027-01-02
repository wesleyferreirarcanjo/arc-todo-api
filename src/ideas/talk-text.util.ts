// The text a person pastes to talk about an idea, to go on with one, or to let a second AI look for what is wrong. No database here.
import { SKILL, StartTool } from '../goals/start-text.util';

/** Under 4000 characters: the theme holds at most 1000 and a title 200. */
export function talkText(input: { project: string; tool: StartTool; theme?: string; idea?: { id: string; title: string }; goOn?: boolean }): string {
  const { project, tool, idea, goOn } = input;
  const theme = input.theme?.replace(/\s+/g, ' ').trim();
  const order = !idea ? 'talk about an idea' : goOn ? 'go on with an idea' : 'look for what is wrong with an idea';
  const lines = idea
    ? [
      `Call get_idea(idea_id="${idea.id}") first. Idea: ${idea.title.replace(/\s+/g, ' ').trim()}`,
      goOn
        ? 'Read what I wrote and chose on it. Answer it with save_ideas in a turn, research what is new, and change the idea to fit.'
        : 'Write what is wrong with save_ideas: turns with role "doubts" and points against, each with its reason. At most three turns, then stop.',
    ]
    : [
      `Call list_ideas(project="${project}") first. Do not suggest a refused idea again.`,
      theme ? `The idea: ${theme}` : 'I have no idea yet. Research and suggest several.',
      'Save each idea with save_ideas as soon as its title is clear, and change it while we talk. Research on the web, give each finding its source, draw it, write points for and against, and ask open questions on the idea.',
    ];
  return [`${SKILL[tool]} ${order} in Arc Todo project ${project}`, ...lines, 'Only a person makes an idea a goal or deletes it.'].join('\n');
}

// ponytail: runnable self-check via npm run test:ideas
if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const start = { claude_code: '/arc-todo-goals', codex: '$arc-todo-goals', other: 'Use the arc-todo-goals skill:' };
  const idea = { id: '3f9a1c22-0000-4000-8000-000000000000', title: 'Dark\r\nmode' };
  for (const tool of ['claude_code', 'codex', 'other'] as const) {
    const first = `${start[tool]} talk about an idea in Arc Todo project arc`;
    const themed = talkText({ project: 'arc', tool, theme: ' A night\n look ' }).split('\n');
    assert.deepEqual(themed.slice(0, 3), [first, 'Call list_ideas(project="arc") first. Do not suggest a refused idea again.', 'The idea: A night look']);
    assert.ok(themed[3].startsWith('Save each idea with save_ideas'));
    assert.equal(themed.length, 5);
    assert.equal(talkText({ project: 'arc', tool }).split('\n')[2], 'I have no idea yet. Research and suggest several.');

    const second = talkText({ project: 'arc', tool, idea }).split('\n');
    assert.deepEqual(second.slice(0, 2), [
      `${start[tool]} look for what is wrong with an idea in Arc Todo project arc`,
      `Call get_idea(idea_id="${idea.id}") first. Idea: Dark mode`,
    ]);
    assert.ok(second[2].startsWith('Write what is wrong with save_ideas'));
    assert.equal(second.at(-1), 'Only a person makes an idea a goal or deletes it.');
    assert.equal(second.length, 4);

    const next = talkText({ project: 'arc', tool, idea, goOn: true }).split('\n');
    assert.deepEqual(next.slice(0, 2), [`${start[tool]} go on with an idea in Arc Todo project arc`, second[1]]);
    assert.ok(next[2].startsWith('Read what I wrote'));
    assert.equal(next.length, 4);
  }
  assert.ok(talkText({ project: 'arc', tool: 'other', theme: 'x'.repeat(1000) }).length < 4000);
  console.log('talk text: ok');
}
