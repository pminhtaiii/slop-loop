/** Keep failure of a validated check distinct from absence of trustworthy runner results. */
import type { VerificationHost } from './task-verify-host.ts';
import type { TaskIdentity } from './task-instruction.ts';

export class CheckHold extends Error {
  readonly reason: 'checks-failed' | 'runner-unavailable';
  constructor(reason: 'checks-failed' | 'runner-unavailable') {
    super(reason);
    this.reason = reason;
  }
}

/** Delegate only check requests following live owner authorization. task-evidence binds every
 * request and validates the echoed recipe, exact input identity and observed tests. */
export class IsolatedChecks implements VerificationHost {
  private readonly host: VerificationHost;
  private readonly identity: TaskIdentity;
  constructor(host: VerificationHost, identity: TaskIdentity) {
    this.host = host;
    this.identity = identity;
  }
  get released(): boolean {
    return this.host.released === true && this.host.policy.retries === 0;
  }
  get policy(): VerificationHost['policy'] {
    return this.host.policy;
  }
  permitted(...args: Parameters<VerificationHost['permitted']>): boolean {
    const [inputs, action] = args;
    return this.released && inputs.taskId === this.identity.taskId && inputs.binding === this.identity.binding && action !== 'retry' && this.host.permitted(...args) === true;
  }
  independent(...args: Parameters<VerificationHost['independent']>): boolean {
    return this.host.independent(...args);
  }
  assess(...args: Parameters<VerificationHost['assess']>): ReturnType<VerificationHost['assess']> {
    return this.host.assess(...args);
  }
  async check(request: Parameters<VerificationHost['check']>[0]): Promise<unknown> {
    try {
      return await this.host.check(request);
    } catch {
      throw new CheckHold('runner-unavailable');
    }
  }
}
