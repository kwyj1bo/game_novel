import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { gripKind, holdPose, type HandFrame } from "../../src/engine/world/grip";

const hand: HandFrame = {
  palm: new THREE.Vector3(0.08, 0, 0),
  finger: new THREE.Vector3(1, 0, 0),
  across: new THREE.Vector3(0, 0, 1),
  normal: new THREE.Vector3(0, -1, 0),
};

describe("grip", () => {
  it("tells long, flat and small objects apart", () => {
    expect(gripKind(new THREE.Vector3(0.03, 0.25, 0.03))).toBe("long"); // candle
    expect(gripKind(new THREE.Vector3(0.15, 0.005, 0.07))).toBe("flat"); // banknote
    expect(gripKind(new THREE.Vector3(0.04, 0.03, 0.04))).toBe("small"); // coins
  });

  it("lays a long object across the palm", () => {
    const size = new THREE.Vector3(0.03, 0.25, 0.03);
    const pose = holdPose(size, new THREE.Vector3(0, 0.125, 0), hand, 1);
    const longAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(pose.quaternion);
    expect(Math.abs(longAxis.dot(hand.across))).toBeCloseTo(1, 5);
  });

  it("lays a flat object against the palm and keeps it a rotation", () => {
    const size = new THREE.Vector3(0.15, 0.005, 0.07);
    const pose = holdPose(size, new THREE.Vector3(0, 0.0025, 0), hand, 1);
    const thin = new THREE.Vector3(0, 1, 0).applyQuaternion(pose.quaternion);
    expect(Math.abs(thin.dot(hand.normal))).toBeCloseTo(1, 5);
    expect(pose.kind).toBe("flat");
    expect(new THREE.Matrix4().makeRotationFromQuaternion(pose.quaternion).determinant()).toBeCloseTo(1, 5);
  });
});
