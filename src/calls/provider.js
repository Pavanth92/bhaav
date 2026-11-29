// CallProvider: the interface every dealer-calling backend implements.
//
//   const callId = await provider.startCall(dealer, request);
//   provider.on('ringing',    ({ callId, at }) => ...);
//   provider.on('answered',   ({ callId, at }) => ...);
//   provider.on('transcript', ({ callId, at, speaker, text }) => ...);
//   provider.on('ended',      ({ callId, at, outcome, reason, quote, raw }) => ...);
//
// Event payloads
//   callId   string   provider's own id for the call (what startCall resolved to)
//   at       string   ISO 8601 timestamp of the event
//   speaker  'agent' | 'dealer' | null   null when the provider doesn't say who spoke
//   outcome  'completed' | 'no_answer' | 'failed'
//   reason   string | null   human-readable reason for no_answer / failed
//   quote    object | null   structured quote if the provider produced one (see DemoProvider)
//   raw      object | null   provider's raw final payload, kept for later extraction
//
// Each call emits at most one 'ringing', one 'answered' and exactly one 'ended'.
// 'transcript' may fire any number of times between 'answered' and 'ended'.

import { EventEmitter } from 'node:events';

export const CALL_EVENTS = Object.freeze(['ringing', 'answered', 'transcript', 'ended']);
export const CALL_OUTCOMES = Object.freeze(['completed', 'no_answer', 'failed']);

export class CallProvider extends EventEmitter {
  /** 'simulated' or 'live'. Stored on every call row and shown in the UI. */
  get mode() {
    throw new Error(`${this.constructor.name} must implement get mode()`);
  }

  /**
   * Place a call to one dealer about one request.
   * @param {{id:number, name:string, phone:string, language?:string}} dealer
   * @param {{id:number, raw_text:string, part_no?:string, brand?:string, qty?:number, needed_by?:string, area?:string}} request
   * @returns {Promise<string>} the provider's call id
   */
  // eslint-disable-next-line no-unused-vars
  async startCall(dealer, request) {
    throw new Error(`${this.constructor.name} must implement startCall()`);
  }

  /** Which of the buyer's dealers to call for a request. Default: all of them. */
  selectDealers(dealers) {
    return dealers;
  }

  /** Best-effort stop of one call (e.g. after a timeout). Optional. */
  // eslint-disable-next-line no-unused-vars
  cancel(callId) {}

  /** Stop timers / release resources. */
  close() {}
}

export const nowIso = () => new Date().toISOString();
