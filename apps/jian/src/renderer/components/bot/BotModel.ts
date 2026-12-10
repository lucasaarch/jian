import { Group, Mesh } from 'three';
import type { Bot } from '../../lib/botAvatar';
import { type Dent, Skin } from './body';
import { type Expression, skinMaterial } from './faceShader';
import { glassesOf } from './glasses';
import { hatOf } from './hats';

export interface Pose extends Expression {
  /** Turned further around than looking does, in radians. */
  twirl: number;
  roll: number;
  squash: number;
  hop: number;
  spin: number;
}

export const restPose: Pose = {
  gazeX: 0,
  gazeY: 0,
  blink: 0,
  joy: 0,
  talk: 0,
  round: 0,
  squeeze: 0,
  blush: 0,
  twirl: 0,
  roll: 0,
  squash: 1,
  hop: 0,
  spin: 0.4,
};

/** How far it turns to look, in radians, at a gaze of 1. */
const YAW = 0.62;
const PITCH = 0.42;

/** A bot in three dimensions. Everything it wears is on its head, and turns with it. */
export class BotModel {
  /** Rests on the ground at -1, around which it squashes and rolls. */
  readonly root = new Group();
  readonly head = new Group();
  private readonly skin: Skin;
  private readonly look = skinMaterial();
  private worn = new Group();
  private hat = new Group();

  constructor(private bot: Bot) {
    this.skin = new Skin(bot.shape);
    const body = new Mesh(this.skin.geometry, this.look.material);
    // What it wears throws a shadow on it. Its own would cut across the soft shading.
    body.receiveShadow = true;
    this.root.position.y = -1;
    this.head.position.y = 1;
    this.root.add(this.head);
    this.head.add(body);
    this.dress(bot);
  }

  /** Puts another bot on. The body melts to its shape as `melt` is called. */
  dress(bot: Bot) {
    if (bot.shape !== this.bot.shape) this.skin.become(bot.shape);
    this.bot = bot;
    this.look.paint(bot);
    this.head.remove(this.worn, this.hat);
    this.undress();
    this.worn = glassesOf(bot);
    this.hat = hatOf(bot);
    this.head.add(this.worn, this.hat);
  }

  melt(share: number) {
    this.skin.melt(share);
  }

  deform(time: number, wobble: number, dent?: Dent) {
    this.skin.deform(time, wobble, dent);
  }

  pose(pose: Pose) {
    const wide = 1 / Math.sqrt(pose.squash);
    this.root.scale.set(wide, pose.squash, wide);
    this.root.position.y = -1 + pose.hop;
    this.root.rotation.z = pose.roll;
    this.head.rotation.set(pose.gazeY * PITCH, pose.gazeX * YAW + pose.twirl, 0, 'YXZ');
    this.look.express(pose);
    const blades = this.hat.getObjectByName('spin');
    if (blades) blades.rotation.y = pose.spin;
  }

  /** Frees the geometry fitted to this body. Accessory materials are shared. */
  private undress() {
    for (const accessory of [this.worn, this.hat]) {
      accessory.traverse((part) => {
        if (part instanceof Mesh) part.geometry.dispose();
      });
    }
  }

  dispose() {
    this.undress();
    this.skin.geometry.dispose();
    this.look.material.dispose();
  }
}
