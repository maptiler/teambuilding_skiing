-- The room Madlain (Altbau, upper floor, 2 beds) is bookable now. New trips get it from seed/trip-template.json;
-- this adds it to trips created before. Safe to run twice (the room's key is trip_id + id).
INSERT OR IGNORE INTO `rooms` (`trip_id`, `id`, `name`, `building`, `floor`, `beds`, `extra_beds`, `ladies_only`)
SELECT `id`, 'madlain', 'Madlain', 'Altbau', 'up', 2, 0, 0 FROM `trips`;
