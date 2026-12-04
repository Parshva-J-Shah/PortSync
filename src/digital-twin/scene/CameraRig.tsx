import { useEffect, useRef } from 'react'
import { OrbitControls } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import type { CameraPreset, Selection } from '@/types'
import { usePortStore } from '@/store/usePortStore'
import { entityAnchor } from '@/digital-twin/anchors'
import { simClock } from '@/simulation/loop'

const PRESETS: Record<CameraPreset, { pos: [number, number, number]; target: [number, number, number] }> = {
  overview: { pos: [420, 320, 470], target: [0, 0, 70] },
  quay: { pos: [-330, 78, 150], target: [-130, 14, -10] },
  scape: { pos: [0, 62, 120], target: [0, 26, -20] },
  yard: { pos: [30, 210, 430], target: [0, 6, 150] },
  rail: { pos: [-260, 120, 560], target: [40, 8, 348] },
  sea: { pos: [-560, 120, -360], target: [-60, 8, -60] },
}

const FOCUS_OFFSETS: Record<string, [number, number, number]> = {
  ship: [-180, 105, -150],
  truck: [-52, 42, -46],
  crane: [10, 58, -105],
  berth: [0, 96, -150],
  warehouse: [0, 130, -190],
  container: [0, 70, -110],
  train: [0, 70, -140],
}

export function CameraRig() {
  const controls = useRef<any>(null)
  const { camera } = useThree()
  const nonce = usePortStore((s) => s.cameraNonce)
  const follow = usePortStore((s) => s.follow)

  const desiredPos = useRef(new THREE.Vector3(420, 320, 470))
  const desiredTarget = useRef(new THREE.Vector3(0, 0, 70))
  const auto = useRef(true)
  const followTarget = useRef(new THREE.Vector3())
  const followInit = useRef(false)
  const temp = useRef(new THREE.Vector3())
  const shiftVec = useRef(new THREE.Vector3())

  const frameSelection = (selection: Selection) => {
    const anchor = entityAnchor(selection, simClock.t)
    if (!anchor) return
    const offset = FOCUS_OFFSETS[selection.kind] ?? [0, 80, -120]
    desiredTarget.current.copy(anchor.position)
    desiredPos.current.set(
      anchor.position.x + offset[0],
      anchor.position.y + offset[1],
      anchor.position.z + offset[2],
    )
    auto.current = true
  }

  useEffect(() => {
    const state = usePortStore.getState()
    if (state.cameraFocus) {
      frameSelection(state.cameraFocus)
    } else {
      const preset = PRESETS[state.cameraPreset] ?? PRESETS.overview
      desiredPos.current.set(...preset.pos)
      desiredTarget.current.set(...preset.target)
      auto.current = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce])

  useEffect(() => {
    followInit.current = false
  }, [follow?.kind, follow?.id])

  useFrame((_, delta) => {
    const state = usePortStore.getState()
    const k = 1 - Math.pow(0.0016, Math.min(delta, 0.05))
    const ctrl = controls.current

    if (state.follow) {
      const anchor = entityAnchor(state.follow, simClock.t)
      if (anchor) {
        temp.current.copy(anchor.position)
        temp.current.y += state.follow.kind === 'ship' ? 12 : 4

        if (!followInit.current) {
          followInit.current = true
          followTarget.current.copy(temp.current)
          frameSelection(state.follow)
        }

        if (!auto.current) {
          shiftVec.current.copy(temp.current).sub(followTarget.current)
          camera.position.add(shiftVec.current)
          if (ctrl) ctrl.target.copy(temp.current)
        }
        followTarget.current.copy(temp.current)
      }
    } else {
      followInit.current = false
    }

    if (auto.current && ctrl) {
      camera.position.lerp(desiredPos.current, k)
      ctrl.target.lerp(desiredTarget.current, k)
      if (camera.position.distanceTo(desiredPos.current) < 2.5) auto.current = false
    }

    ctrl?.update?.()
  })

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enableDamping
      dampingFactor={0.075}
      minDistance={26}
      maxDistance={1250}
      maxPolarAngle={Math.PI / 2 - 0.035}
      panSpeed={1.1}
      rotateSpeed={0.62}
      zoomSpeed={0.85}
      onStart={() => {
        auto.current = false
      }}
    />
  )
}
