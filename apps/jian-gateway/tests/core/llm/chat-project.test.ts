import { describe, expect, it } from 'vitest';
import { chatProject } from '../../../src/core/llm/chat-project.js';

describe('chat projects', () => {
  it('accepts a GitHub repository name, not an arbitrary URL or tool instruction', () => {
    expect(chatProject.safeParse({ kind: 'github', repository: 'octo/example' }).success).toBe(
      true,
    );
    expect(
      chatProject.safeParse({ kind: 'github', repository: 'https://example.com/a' }).success,
    ).toBe(false);
  });

  it('accepts absolute folder selections on Unix and Windows', () => {
    for (const path of ['/home/octo/project', 'C:\\Users\\Octo\\Project']) {
      expect(chatProject.safeParse({ kind: 'folder', path }).success).toBe(true);
    }
    expect(chatProject.safeParse({ kind: 'folder', path: '../project' }).success).toBe(false);
  });
});
