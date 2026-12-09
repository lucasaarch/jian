import { describe, expect, it } from 'vitest';
import { JianGateway } from '../../src/core/jian-gateway.js';

describe('JianGateway lifecycle', () => {
  const logger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    flush: () => {},
  };

  it('runs database migrations before accepting HTTP traffic', async () => {
    const events: string[] = [];
    const gateway = new JianGateway(
      {
        migrate: async () => void events.push('migrate'),
        close: async () => void events.push('database close'),
      },
      {
        start: async () => void events.push('http start'),
        stop: async () => void events.push('http stop'),
      },
      logger,
      { execute: async () => void events.push('ensure local tenant') },
      'local',
    );

    await gateway.start();

    expect(events).toEqual(['migrate', 'ensure local tenant', 'http start']);
  });

  it('drains HTTP before closing the database and shares concurrent shutdown', async () => {
    const events: string[] = [];
    let finishHttpShutdown!: () => void;
    const gateway = new JianGateway(
      {
        migrate: async () => {},
        close: async () => void events.push('database close'),
      },
      {
        start: async () => {},
        stop: async () => {
          events.push('http stop started');
          await new Promise<void>((resolve) => {
            finishHttpShutdown = resolve;
          });
          events.push('http stopped');
        },
      },
      logger,
      { execute: async () => {} },
      'local',
    );

    const firstStop = gateway.stop('SIGTERM');
    const secondStop = gateway.stop('SIGINT');

    expect(events).toEqual(['http stop started']);
    finishHttpShutdown();
    await Promise.all([firstStop, secondStop]);

    expect(events).toEqual(['http stop started', 'http stopped', 'database close']);
  });
});
