import type { Api } from './api.ts';
import { BoardLoad, BoardRunning } from './BoardPanel.tsx';
import { createBoardSession, type Connect } from './boardSession.ts';
import type { ExampleGroup } from './Examples.tsx';
import { RepoCheck, type RepoCheckValue } from './RepoCheck.tsx';

export interface AppProps {
  api: Pick<Api, 'repo' | 'examples' | 'bitstream'>;
  connect: Connect;
  exampleGroups?: ExampleGroup[];
}

export function App(props: AppProps) {
  let repository!: RepoCheckValue;
  const session = createBoardSession(() => props.connect);

  const design = async () => {
    const { sha } = repository.chosen()!;
    const { owner, repo, design } = repository.status()!;
    const { title, clockHz, clockFrom, limit } = design!;
    return { ...await props.api.bitstream(owner, repo, sha), title, from: `${owner}/${repo}`, sha, clockHz, clockFrom, limit };
  };

  return (
    <main>
      <header>
        <h1>Tiny Tapeout FPGA flasher</h1>
        <p>Run your Tiny Tapeout project on a real FPGA board, straight from your GitHub repo.</p>
      </header>

      <RepoCheck api={props.api} exampleGroups={props.exampleGroups} ref={(value) => { repository = value; }}>
        <BoardLoad session={session} ready={!!repository.chosen() && !!repository.status()?.design} keepAtFirst design={design} />
      </RepoCheck>
      <BoardRunning session={session} />
    </main>
  );
}
