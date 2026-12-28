import { type GatewaySettings, gatewaySettingsPatchSchema } from '@jian/contracts';
import { eq } from 'drizzle-orm';
import { gatewayTimeZone } from '../core/time-zone.js';
import type { Store } from '../storage/database.js';
import { gatewaySettings } from '../storage/schema.js';
import type { Telemetry } from '../telemetry/service.js';

/** Settings of the whole installation: what every profile shares, such as its time zone. */
export class Settings {
  private telemetry?: Pick<Telemetry, 'state' | 'set'>;

  constructor(
    private readonly store: Store,
    private readonly configuredTimeZone?: string,
  ) {}

  /** Set by the gateway, which knows the host it reports from. */
  useTelemetry(telemetry: Pick<Telemetry, 'state' | 'set'>) {
    this.telemetry = telemetry;
  }

  async read(): Promise<GatewaySettings> {
    const telemetry = this.telemetry ? { telemetry: await this.telemetry.state() } : {};
    return { ...(await this.zone()), ...telemetry };
  }

  private async zone(): Promise<GatewaySettings> {
    // The environment wins without deleting a previously saved value, so removing the var
    // restores the old setting during a rollback.
    if (this.configuredTimeZone) {
      return { timeZone: this.configuredTimeZone, timeZoneSource: 'setting' };
    }
    const [setting] = await this.store.db
      .select()
      .from(gatewaySettings)
      .where(eq(gatewaySettings.key, 'timeZone'));
    const chosen = setting?.value;

    return typeof chosen === 'string'
      ? { timeZone: chosen, timeZoneSource: 'setting' }
      : { timeZone: gatewayTimeZone(), timeZoneSource: 'host' };
  }

  /** The zone agents read the time in and schedules default to. */
  async timeZone() {
    return (await this.read()).timeZone;
  }

  async update(input: unknown) {
    const { timeZone, telemetry } = gatewaySettingsPatchSchema.parse(input);
    if (telemetry !== undefined) await this.telemetry?.set(telemetry);
    if (timeZone === null) {
      await this.store.db.delete(gatewaySettings).where(eq(gatewaySettings.key, 'timeZone'));
    } else if (timeZone !== undefined) {
      await this.write('timeZone', timeZone);
    }

    return this.read();
  }

  private async write(key: string, value: string) {
    await this.store.db
      .insert(gatewaySettings)
      .values({ key, value })
      .onConflictDoUpdate({
        target: gatewaySettings.key,
        set: { value, updatedAt: new Date() },
      });
  }
}
