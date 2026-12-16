const joint = `(json_extract(r.snapshot_json,'$.meeting.blind') IS 1
    AND json_extract(r.snapshot_json,'$.meeting.messageRoundId') IS NOT NULL)`;
const ordinary = "coalesce(json_extract(r.snapshot_json,'$.aside'),0)=0";
const terminal = (event: string) => `${event}.type='run.state_changed'
    AND json_extract(${event}.event_json,'$.payload.to') IN ('succeeded','failed')`;

export const CONVERSATION_COMPLETIONS_MIGRATION = {
  name: '0104_conversation_completions',
  sql: `
CREATE TABLE IF NOT EXISTS conversation_completions (
  position INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  run_id TEXT,
  round_id TEXT,
  event_id TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('succeeded','failed')),
  CHECK ((run_id IS NOT NULL AND round_id IS NULL) OR (run_id IS NULL AND round_id IS NOT NULL AND outcome='failed'))
) STRICT;
CREATE INDEX IF NOT EXISTS completions_by_session ON conversation_completions(session_id, position);
CREATE INDEX IF NOT EXISTS completions_by_time ON conversation_completions(at);

INSERT OR IGNORE INTO conversation_completions(position,session_id,run_id,event_id,at,outcome)
SELECT e.rowid,s.id,r.id,e.event_id,
  strftime('%Y-%m-%dT%H:%M:%fZ',coalesce(json_extract(c.value,'$.completion.at'),json_extract(e.event_json,'$.recordedAt'))),
  coalesce(json_extract(c.value,'$.completion.outcome'),json_extract(e.event_json,'$.payload.to'))
FROM run_events e JOIN runs r ON r.id=e.run_id JOIN work_sessions s ON s.id=r.session_id
LEFT JOIN json_each(CASE WHEN ${joint} THEN s.meeting_json END,'$.rounds') c
  ON json_extract(c.value,'$.kind')='synthesis'
  AND json_extract(c.value,'$.basedOnRoundId')=json_extract(r.snapshot_json,'$.meeting.messageRoundId')
WHERE ${terminal('e')} AND ${ordinary}
  AND (NOT ${joint} OR (json_extract(c.value,'$.stoppedAt') IS NULL AND
    (json_extract(c.value,'$.completion.runId')=r.id OR (json_type(c.value,'$.completion') IS NULL AND
      json_extract(c.value,'$.answers[0].runId')=r.id))));

UPDATE session_visits AS v SET through_event=coalesce((
  SELECT max(position) FROM conversation_completions WHERE session_id=v.session_id AND position<=v.through_event
),0) WHERE through_event>0 AND NOT EXISTS (
  SELECT 1 FROM conversation_completions WHERE session_id=v.session_id AND position=v.through_event
);

CREATE TRIGGER IF NOT EXISTS record_run_completion AFTER INSERT ON run_events
WHEN ${terminal('NEW')}
BEGIN
  INSERT INTO conversation_completions(session_id,run_id,event_id,at,outcome)
  SELECT s.id,r.id,NEW.event_id,strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(NEW.event_json,'$.recordedAt')),
    json_extract(NEW.event_json,'$.payload.to')
  FROM runs r JOIN work_sessions s ON s.id=r.session_id
  WHERE r.id=NEW.run_id AND ${ordinary} AND NOT ${joint};
END;

CREATE TRIGGER IF NOT EXISTS record_meeting_completion AFTER UPDATE OF meeting_json ON work_sessions
WHEN NEW.meeting_json IS NOT NULL AND NEW.meeting_json IS NOT OLD.meeting_json
BEGIN
  INSERT INTO conversation_completions(session_id,run_id,round_id,event_id,at,outcome)
  SELECT NEW.id,e.run_id,
    CASE WHEN e.run_id IS NULL THEN json_extract(c.value,'$.basedOnRoundId') END,
    coalesce(e.event_id,json_extract(c.value,'$.basedOnRoundId')),
    strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(c.value,'$.completion.at')),
    json_extract(c.value,'$.completion.outcome')
  FROM json_each(NEW.meeting_json,'$.rounds') c
  LEFT JOIN run_events e ON e.run_id=json_extract(c.value,'$.completion.runId') AND ${terminal('e')}
  WHERE json_extract(c.value,'$.kind')='synthesis'
    AND json_extract(c.value,'$.stoppedAt') IS NULL
    AND json_type(c.value,'$.completion')='object'
    AND (e.run_id IS NOT NULL OR json_type(c.value,'$.completion.runId')='null')
  ON CONFLICT(event_id) DO NOTHING;
END;`,
};
