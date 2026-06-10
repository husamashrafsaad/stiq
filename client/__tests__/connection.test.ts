import {describeConnection, isOnline} from '../src/connection';

describe('connection state model', () => {
  it('only reports online for a live Tor circuit', () => {
    expect(isOnline('connected')).toBe(true);
    expect(isOnline('disconnected')).toBe(false);
    expect(isOnline('starting-tor')).toBe(false);
    expect(isOnline('connecting-bridge')).toBe(false);
    expect(isOnline('offline')).toBe(false);
  });

  it('labels every state', () => {
    expect(describeConnection('connected')).toMatch(/Tor/);
    expect(describeConnection('offline')).toMatch(/Offline/);
    expect(describeConnection('disconnected')).toBe('Disconnected');
  });
});
