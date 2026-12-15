import { asClass, asValue, createContainer, InjectionMode } from 'awilix';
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
    const container = createContainer({ injectionMode: InjectionMode.PROXY });
    container.register({
      database: asValue({
        migrate: async () => void events.push('migrate'),
        close: async () => void events.push('database close'),
      }),
      httpServer: asValue({
        start: async () => void events.push('http start'),
        stop: async () => void events.push('http stop'),
      }),
      logger: asValue(logger),
      performanceMonitor: asValue({
        start: () => void events.push('performance start'),
        stop: () => void events.push('performance stop'),
      }),
      ensureLocalTenant: asValue({
        execute: async () => void events.push('ensure local tenant'),
      }),
      tenancyMode: asValue('local'),
      codingWorkspace: asValue(undefined),
      backgroundServices: asValue([]),
      jianGateway: asClass(JianGateway),
    });
    const gateway = container.resolve<JianGateway>('jianGateway');

    await gateway.start();

    expect(events).toEqual(['migrate', 'ensure local tenant', 'http start', 'performance start']);
  });

  it('drains HTTP before closing the database and shares concurrent shutdown', async () => {
    const events: string[] = [];
    let finishHttpShutdown!: () => void;
    const gateway = new JianGateway({
      database: {
        migrate: async () => {},
        close: async () => void events.push('database close'),
      },
      httpServer: {
        start: async () => {},
        stop: async () => {
          events.push('http stop started');
          await new Promise<void>((resolve) => {
            finishHttpShutdown = resolve;
          });
          events.push('http stopped');
        },
      },
      performanceMonitor: {
        start: () => {},
        stop: () => void events.push('performance stop'),
      },
      logger,
      ensureLocalTenant: { execute: async () => {} },
      tenancyMode: 'local',
      codingWorkspace: { close: async () => void events.push('coding jobs stopped') },
    });

    const firstStop = gateway.stop('SIGTERM');
    const secondStop = gateway.stop('SIGINT');

    expect(events).toEqual(['http stop started']);
    finishHttpShutdown();
    await Promise.all([firstStop, secondStop]);

    expect(events).toEqual([
      'http stop started',
      'http stopped',
      'performance stop',
      'coding jobs stopped',
      'database close',
    ]);
  });
});
