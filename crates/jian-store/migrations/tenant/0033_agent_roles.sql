-- What an agent was made to be, by the name the code gives it. It is written when the agent is
-- made and by nothing after: the instructions column is what a person adds over it. Null for an
-- agent made without one, as an imported one is.
ALTER TABLE agents ADD COLUMN role text;

-- Until now the panel copied a role's text into the instructions. Where it is still there word
-- for word the agent has that role, and nothing added over it.
UPDATE agents
   SET role = roles.name, instructions = ''
  FROM (VALUES
    ('19e73511b550b8033109bb3bb1f3977c', 'personal-assistant'),
    ('31713e72989b0845d161c94f9293142b', 'developer'),
    ('b3dacf89d57ebb2a6bd04b246414337e', 'research-partner'),
    ('dc0f94977b023c0742b86c0ac3bf7f18', 'creative-partner'),
    ('0500a1b7778fcd8bcf59a15cd46173d8', 'writing-partner'),
    ('8a565d82214e1cfe463e37e97585277e', 'project-planner'),
    ('1fef48d705e95e9d6a3de6357a3dc6da', 'learning-companion')
  ) AS roles (digest, name)
 WHERE md5(agents.instructions) = roles.digest;
