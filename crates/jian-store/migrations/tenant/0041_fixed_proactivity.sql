-- How much an agent does by itself is the gateway's to say: whether it does anything, and whether it
-- acts or suggests, is all that is chosen. Whoever had let it spend nothing goes on spending nothing.
UPDATE agent_config
   SET proactivity = CASE WHEN max_wakes_per_day = 0 OR max_proactive_runs_per_day = 0
                          THEN 'off' ELSE proactivity END,
       max_wakes_per_day = NULL,
       max_proactive_runs_per_day = NULL,
       round_every_hours = NULL
 WHERE max_wakes_per_day IS NOT NULL
    OR max_proactive_runs_per_day IS NOT NULL
    OR round_every_hours IS NOT NULL;
