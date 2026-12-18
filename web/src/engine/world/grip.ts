import * as THREE from "three";

// How a hand holds an object, from the object's shape:
//   long   - a candle, a bottle, a hank of hair: gripped in the fist, its long
//            side across the palm (upright when the forearm is raised);
//   flat   - a letter, a banknote, a packet: lying against the palm, its long
//            side along the fingers;
//   small  - coins, a watch, a comb: cupped in the palm.
export type GripKind = "long" | "flat" | "small";

// The hand's frame, in the hand bone's own space: the palm's centre and three
// unit axes (along the fingers, across the knuckles, and out of the palm).
export interface HandFrame {
  palm: THREE.Vector3;
  finger: THREE.Vector3;
  across: THREE.Vector3;
  normal: THREE.Vector3;
}

export function gripKind(size: THREE.Vector3): GripKind {
  const [a, b, c] = [size.x, size.y, size.z].sort((p, q) => p - q);
  // Flat first: a banknote is long as well as thin, and lies against the palm.
  if (a < 0.4 * b) return "flat";
  if (c > 1.8 * b) return "long";
  return "small";
}

// Where an object goes in the hand and how it turns, in the hand's space.
// `size` and `center` are the object's own box (its node at scale 1); the
// object node is scaled by 1 / handScale so it keeps its world size.
export function holdPose(size: THREE.Vector3, center: THREE.Vector3, hand: HandFrame, handScale: number): { position: THREE.Vector3; quaternion: THREE.Quaternion; kind: GripKind } {
  const kind = gripKind(size);
  const dims = [size.x, size.y, size.z];
  const order = [0, 1, 2].sort((p, q) => dims[p] - dims[q]); // thin, middle, long
  const axis = (i: number) => new THREE.Vector3(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0);
  const thin = axis(order[0]);
  const mid = axis(order[1]);
  const long = axis(order[2]);
  // Which hand axis each of the object's axes lies along.
  const [toLong, toMid, toThin] =
    kind === "long" ? [hand.across, hand.finger, hand.normal] : [hand.finger, hand.across, hand.normal];
  const from = new THREE.Matrix4().makeBasis(long, mid, thin);
  const to = new THREE.Matrix4().makeBasis(toLong.clone(), toMid.clone(), toThin.clone());
  // Keep it a rotation (no mirror): flip the middle axis if the bases differ in handedness.
  if (from.determinant() * to.determinant() < 0) to.makeBasis(toLong.clone(), toMid.clone().negate(), toThin.clone());
  const rot = to.multiply(from.transpose());
  const quaternion = new THREE.Quaternion().setFromRotationMatrix(rot);
  // Rest the object on the palm: its centre sits half its thickness out from it.
  const depth = (kind === "long" ? dims[order[1]] / 2 : dims[order[0]] / 2) / handScale + 0.012;
  const position = hand.palm
    .clone()
    .addScaledVector(hand.normal, depth)
    .sub(center.clone().divideScalar(handScale).applyQuaternion(quaternion));
  return { position, quaternion, kind };
}
