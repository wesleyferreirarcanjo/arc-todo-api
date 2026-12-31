import { Injectable } from '@nestjs/common';
import { promises as dns } from 'dns';
import {
  Availability,
  NAME_TLDS,
  NameTld,
  combineAvailability,
  dnsErrorToAvailability,
  rdapUrl,
  reserveSlot,
  slugifyName,
} from './name-check.util';

const RDAP_TIMEOUT_MS = 6000;
const MAX_QUEUE_MS = 20_000;
// Google's registry accepted requests again 2 to 7s after a 429.
const RETRY_AFTER_429_MS = 7000;

// ponytail: paces one host (pubapi.registry.google) per API process, so several instances or heavy
// concurrent use still hit 429 or the queue cap; upgrade path is a shared limiter and result cache.
const googleStarts: number[] = [];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForGoogleSlot(deadline: number): Promise<boolean> {
  const at = reserveSlot(googleStarts, Date.now(), deadline);
  if (at === null) return false;
  await sleep(at - Date.now());
  return true;
}
const USER_AGENT = 'ArcTodo-NameCheck/1.0 (https://arc-todo)';

export type DomainCheck = {
  host: string;
  tld: string;
  dnsStatus: Availability;
  rdapStatus: Availability;
  availability: Availability;
  checkedAt: string;
};

@Injectable()
export class NameCheckService {
  async checkName(name: string, endings: readonly NameTld[] = NAME_TLDS): Promise<DomainCheck[]> {
    const slug = slugifyName(name);
    if (!slug) {
      return [];
    }
    return Promise.all(
      NAME_TLDS.filter((tld) => endings.includes(tld)).map(async (tld) => {
        const host = `${slug}.${tld}`;
        const dnsStatus = await this.lookupDns(host);
        // A DNS hit already means taken, so spare the registry that request.
        const rdapStatus =
          dnsStatus === 'taken' ? 'unknown' : await this.lookupRegistry(host, tld);
        return {
          host,
          tld,
          dnsStatus,
          rdapStatus,
          availability: combineAvailability(dnsStatus, rdapStatus),
          checkedAt: new Date().toISOString(),
        };
      }),
    );
  }

  private async lookupDns(host: string): Promise<Availability> {
    const settled = await Promise.allSettled([
      dns.resolveNs(host),
      dns.resolve4(host),
    ]);
    const fulfilled = settled.some((item) => item.status === 'fulfilled');
    if (fulfilled) {
      return 'taken';
    }
    const availabilities = settled.map((item) =>
      item.status === 'rejected'
        ? dnsErrorToAvailability(item.reason)
        : 'unknown',
    );
    if (availabilities.every((status) => status === 'available')) {
      return 'available';
    }
    return 'unknown';
  }

  private async lookupRegistry(host: string, tld: NameTld): Promise<Availability> {
    const google = tld === 'app' || tld === 'dev';
    const deadline = Date.now() + MAX_QUEUE_MS;
    if (google && !(await waitForGoogleSlot(deadline))) return 'unknown';
    let status = await this.lookupRdap(host, tld);
    if (status === 'limited' && google && Date.now() + RETRY_AFTER_429_MS <= deadline) {
      await sleep(RETRY_AFTER_429_MS);
      if (await waitForGoogleSlot(deadline)) status = await this.lookupRdap(host, tld);
    }
    return status === 'limited' ? 'unknown' : status;
  }

  private async lookupRdap(host: string, tld: NameTld): Promise<Availability | 'limited'> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RDAP_TIMEOUT_MS);
    try {
      const response = await fetch(rdapUrl(host, tld), {
        method: 'GET',
        signal: controller.signal,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/rdap+json, application/json' },
      });
      if (response.status === 404) {
        return 'available';
      }
      if (response.status === 200) {
        return 'taken';
      }
      return response.status === 429 ? 'limited' : 'unknown';
    } catch {
      return 'unknown';
    } finally {
      clearTimeout(timer);
    }
  }
}
