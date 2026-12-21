import { afterEach } from 'vitest';
import { goTo } from './route';

// Happy DOM can finish cancelled native animations. Use Motion's JavaScript path in these tests.
Reflect.deleteProperty(Element.prototype, 'animate');

afterEach(() => goTo('/'));
