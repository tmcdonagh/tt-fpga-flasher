import { For, Show } from 'solid-js';

export interface Example {
  /** "owner/repo" on GitHub. */
  repo: string;
  title: string;
  about: string;
  /** What has to be plugged into the board, besides USB. */
  needs: string;
  /** The repo is a GitHub template made for copying. */
  template?: boolean;
  /** The project in Wokwi, for designs that are drawn there. The drawing shows how it works. */
  wokwi?: string;
}

export interface ExampleGroup {
  title: string;
  open?: boolean;
  examples: Example[];
}

/** The examples on the front page. The /box page has its own list in server/examples.json. */
export const EXAMPLE_GROUPS: ExampleGroup[] = [
  {
    title: 'Start here',
    open: true,
    examples: [
      {
        repo: 'tmcdonagh/tt-7-segment-figure-8', title: '7-segment figure 8', wokwi: 'https://wokwi.com/projects/478982932458958849',
        about: 'A light runs in a figure 8 on the display. Made in Wokwi.',
        needs: 'nothing',
      },
      {
        repo: 'tmcdonagh/tt-name-invaders', title: 'Name Invaders', template: true,
        about: 'Space Invaders, but the invaders are the letters of your name.',
        needs: 'Tiny VGA Pmod, a VGA monitor, and a Gamepad Pmod. Without a gamepad, switches 1 to 4 are left, right, fire and start. Keep switches 5 to 7 off',
      },
    ],
  },
  {
    title: 'Nothing to plug in',
    examples: [
      {
        repo: 'tmcdonagh/tt-name-speller', title: 'Name speller', template: true,
        about: 'Spells your name on the display, one letter at a time. Switches 1 to 3 make it faster, backward and pause.',
        needs: 'nothing',
      },
      {
        repo: 'tmcdonagh/tt-dice', title: 'Dice', template: true,
        about: 'Flip switch 1 to roll. Your die can have 2 to 99 sides.',
        needs: 'nothing',
      },
      {
        repo: 'tmcdonagh/tt-combination-lock', title: 'Combination lock', template: true,
        about: 'Opens only when all eight switches match a secret code.',
        needs: 'nothing',
      },
      {
        repo: 'tmcdonagh/tt-logic-gates', title: 'Logic gates', template: true,
        about: 'A wire, NOT, AND, OR and a latch that remembers, each with its own switches and light.',
        needs: 'nothing',
      },
    ],
  },
  {
    title: 'More designs',
    examples: [
      {
        repo: 'tmcdonagh/tt-bouncing-name', title: 'Bouncing name', template: true,
        about: 'Your name bounces around the screen and changes color at every edge.',
        needs: 'Tiny VGA Pmod and a VGA monitor',
      },
      {
        repo: 'tmcdonagh/tt26d-guitar-pedal', title: 'Silicon guitar pedal',
        about: 'Distortion, phaser, tremolo and echo for a guitar.',
        needs: 'an audio Pmod, a memory Pmod and more. See its GitHub page',
      },
    ],
  },
];

export function Examples(props: { groups: ExampleGroup[]; onPick: (repo: string) => void }) {
  return (
    <section class="examples" aria-label="Example designs">
      <p class="quiet">Nothing of your own yet? Try one of these.</p>
      <For each={props.groups}>{(group) => (
        <details open={group.open}>
          <summary>{group.title}</summary>
          <ul>
            <For each={group.examples}>{(example) => (
              <li>
                <strong>{example.title}</strong>
                <p>{example.about}</p>
                <p class="quiet">Plug in: {example.needs}.</p>
                <div class="example-actions">
                  <button type="button" aria-label={`Try ${example.title}`} onClick={() => props.onPick(example.repo)}>Try it</button>
                  <Show when={example.template}>
                    <a href={`https://github.com/${example.repo}/generate`} target="_blank" rel="noreferrer" aria-label={`Make ${example.title} yours`}>Make it yours</a>
                  </Show>
                  <Show when={example.wokwi}>{(url) => (
                    <a href={url()} target="_blank" rel="noreferrer" aria-label={`${example.title} on Wokwi`}>Wokwi</a>
                  )}</Show>
                  <a href={`https://github.com/${example.repo}`} target="_blank" rel="noreferrer" aria-label={`${example.title} on GitHub`}>
                    {example.template ? 'How it works' : example.wokwi ? 'GitHub' : 'See it on GitHub'}</a>
                </div>
              </li>
            )}</For>
          </ul>
        </details>
      )}</For>
    </section>
  );
}
