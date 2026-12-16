/** The standalone Gateway shares one Drizzle client and PostgreSQL lifecycle per process. */
import { config } from '../config.js';
import { createDatabase } from '../database.js';

export const processDatabase = createDatabase(config);
export const db = processDatabase.db;
