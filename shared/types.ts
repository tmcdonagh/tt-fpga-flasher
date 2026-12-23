/** What the server tells the page. Used by both. */
export type JobState = 'missing' | 'never_run' | 'running' | 'failed' | 'passed';

export interface GdsStatus {
  state: JobState;
  /** Names of the jobs that failed, as GitHub shows them. */
  failedJobs: string[];
  runUrl: string | null;
  /** The 3D view, when the repo published one. */
  viewerUrl: string | null;
}

export interface FpgaStatus {
  state: JobState | 'expired';
  runUrl: string | null;
  /** The repo's FPGA Action page, where the "Run workflow" button is. */
  workflowUrl: string;
}

export interface CommitStatus {
  sha: string;
  gds: GdsStatus;
  fpga: FpgaStatus;
  ready: boolean;
}

/** How fast this FPGA build can be clocked. */
export type ClockLimit =
  | { kind: 'hz'; hz: number }
  | { kind: 'none' }
  | { kind: 'unknown'; hz: 12_000_000 };

export interface DesignInfo {
  title: string;
  topModule: string;
  /** The clock the project asks for; 0 when it doesn't use one. */
  clockHz: number;
  /** Where clockHz came from, or why none could be found. */
  clockFrom: 'info' | 'wokwi' | 'none' | 'unreachable';
  limit: ClockLimit;
}

/** A Wokwi project as Verilog, for building in the browser. */
export interface WokwiDesign {
  id: string;
  verilog: string;
  clockHz: number;
  clockFrom: 'wokwi' | 'none' | 'unreachable';
}

export interface RepoStatus {
  owner: string;
  repo: string;
  latest: CommitStatus;
  /** An earlier commit that is ready, when the latest one isn't. */
  olderReady: CommitStatus | null;
  /** Details of the ready commit, if there is one. */
  design: DesignInfo | null;
  /** GitHub couldn't be reached, so this is the last ready commit we have a copy of. */
  saved: boolean;
}

export interface BoxState {
  online: boolean;
  board: 'ready' | 'missing' | 'not_fpga';
  loading: { title: string } | null;
  running: {
    title: string;
    repo: string;
    sha: string;
    clock: { setHz: number; actualHz: number };
    wantHz: number;
    /** What the design asked for, and where that came from. */
    designHz: number;
    clockFrom: DesignInfo['clockFrom'];
    limit: ClockLimit;
  } | null;
  pins: { inputs: number; outputs: number } | null;
  problem: string | null;
}

export type BoxEvent = BoxState & Pick<BoxView, 'locked'>;

export interface BoxView {
  name: string;
  online: boolean;
  role: 'owner' | 'guest' | null;
  /** Anyone may watch, without a code. */
  public: boolean;
  locked: boolean;
}

export interface ApiError {
  code:
    | 'bad_link' | 'wokwi_link' | 'not_found' | 'github_busy' | 'github_down'
    | 'not_ready' | 'bad_bundle' | 'slow_down' | 'wokwi_down';
  message: string;
  retryAt?: string;
}
