"use client"

import { Check } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import * as React from "react"

/** idle: waiting. checking: asking the server. wrong: the boxes are falling or getting up. right: verified. */
type Phase = "idle" | "checking" | "wrong" | "right"

const defaultCopy = {
  title: "Check your phone",
  description: "Enter the {length}-digit code we sent you.",
  label: "Verification code",
  submit: "Verify",
  checking: "Checking",
  done: "Verified",
  verified: "Code verified.",
  wrong: "Wrong code. Try again.",
  failed: "Couldn't check it. Try again.",
  incomplete: "Enter all {length} digits.",
  resendAsk: "Didn't get it?",
  resend: "Send a new code",
  resendIn: "Resend code in {time}",
  sent: "A new code is on its way.",
  back: "Use a different number",
}

/** A touch screen: the on-screen keyboard covers the card, so it closes when the code is complete. */
const onTouchScreen = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches

export interface DominoCodeProps {
  /** Return true, or a promise of true, when the code is right. */
  onVerify: (code: string) => boolean | Promise<boolean>
  /** Called after the right code, when the stamp is on the button. */
  onSuccess?: () => void
  /** Called when the person asks for a new code. Leave it out to hide the link. */
  onResend?: () => void
  /** Called when the person wants to go back and change the phone number or email. Leave it out to hide the link. */
  onBack?: () => void
  /** Number of digits. */
  length?: number
  /** Digits that are filled in at the start. */
  defaultValue?: string
  /** Seconds before a new code can be asked for. */
  cooldown?: number
  /** How hard the first box is pushed. 1 is normal, 2 is a slap. */
  push?: number
  /** Seconds the fallen boxes lie there before they get up. */
  rest?: number
  /** Puts the cursor in the code when the card appears. Touch screens never do, so the keyboard stays shut. */
  autoFocus?: boolean
  /** Small mark above the title. */
  logo?: React.ReactNode
  /** Replace any of the words. {length} and {time} are filled in. */
  copy?: Partial<typeof defaultCopy>
  /** Makes the card a pane of frosted glass. Use it over a page with color behind it. */
  glass?: boolean
  className?: string
}

const ease = [0.16, 1, 0.3, 1] as const
/** Green for a verified code, and the dark color for things that lie on it. Themes can set both. */
const good = "var(--success, oklch(0.72 0.17 150))"
const onGood = "var(--success-foreground, oklch(0.2 0.04 150))"
/** How much of the card color a glass card keeps, in percent. The rest is the page behind it. */
const GLASS = 68
const mix = (color: string, percent: number) => `color-mix(in oklab, ${color} ${percent}%, transparent)`

type Point = [number, number]

const CheckIcon = () => (
  <Check className="size-5 shrink-0" strokeWidth={2.25} aria-hidden="true" />
)

/** A digit that was thrown out of its box. */
type Loose = { el: HTMLSpanElement; x: number; y: number; vx: number; vy: number; turn: number; spin: number; size: number; gone: number }

/** A thing that was just hit glows in this color for a moment, before it turns red. */
const hot = "color-mix(in oklab, var(--destructive) 30%, oklch(1 0 0))"

/** Small bits that fly off where two things hit. They are drawn in `layer` and take themselves away. */
const burst = (layer: HTMLElement, x: number, y: number, count: number, color: string, aim: number, spread: number, power: number) => {
  for (let i = 0; i < count; i++) {
    const angle = aim + (SCATTER[(i * 2 + count) % SCATTER.length] - 0.5) * spread
    const far = power * (0.45 + 0.55 * SCATTER[(i + 3) % SCATTER.length])
    const dx = Math.cos(angle) * far
    const dy = Math.sin(angle) * far
    const el = document.createElement("span")
    el.className = "absolute top-0 left-0 size-1 rounded-full will-change-transform"
    el.style.background = color
    layer.appendChild(el)
    el.animate(
      [
        { transform: `translate(${x}px,${y}px) scale(1.5)`, opacity: 1 },
        { transform: `translate(${x + dx * 0.72}px,${y + dy * 0.72}px) scale(1)`, opacity: 1, offset: 0.5 },
        { transform: `translate(${x + dx}px,${y + dy + far * 0.35}px) scale(0.2)`, opacity: 0 },
      ],
      { duration: 260 + 170 * SCATTER[(i + 1) % SCATTER.length], easing: "cubic-bezier(0.2, 0.7, 0.4, 1)" },
    ).onfinish = () => el.remove()
  }
}
/** Half the size of a loose digit, as a solid thing. */
const R = 10
/** Fixed numbers between 0 and 1, so the digits scatter the same way every time. */
const SCATTER = [0.35, 0.8, 0.1, 0.6, 0.95, 0.45]

/**
 * Measures things in the card's own pixels. The browser reports sizes as they look on screen, and a zoomed page or a scaled
 * parent makes those differ from the pixels that the card's own styles count in.
 */
const sizer = (card: HTMLElement) => {
  const k = card.getBoundingClientRect().width / card.offsetWidth || 1
  return (el: Element) => {
    const r = el.getBoundingClientRect()
    return { left: r.left / k, right: r.right / k, top: r.top / k, bottom: r.bottom / k, width: r.width / k, height: r.height / k }
  }
}

/** The corners of a box that has turned by `angle` around its bottom right corner, which stands at x. Up is negative. */
const corners = (x: number, angle: number, w: number, h: number): Point[] => {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return (
    [
      [-w, 0],
      [-w, -h],
      [0, -h],
      [0, 0],
    ] as Point[]
  ).map(([px, py]) => [x + px * c - py * s, px * s + py * c])
}

/** True when two boxes do not touch. */
const apart = (a: Point[], b: Point[]) => {
  for (const box of [a, b])
    for (let i = 0; i < 2; i++) {
      const nx = box[i + 1][1] - box[i][1]
      const ny = box[i][0] - box[i + 1][0]
      const along = (p: Point) => p[0] * nx + p[1] * ny
      const a0 = Math.min(...a.map(along))
      const a1 = Math.max(...a.map(along))
      const b0 = Math.min(...b.map(along))
      const b1 = Math.max(...b.map(along))
      if (a1 < b0 || b1 < a0) return true
    }
  return false
}

/**
 * A one-time code input. A wrong code tips the first box, it knocks over the next one, and they all fall in a chain like dominoes.
 * Then they get up again, the last one first. The right code makes the boxes click together into one bar, and the bar comes down on the button like a stamp.
 */
export function DominoCode({
  onVerify,
  onSuccess,
  onResend,
  onBack,
  length = 6,
  defaultValue = "",
  cooldown = 30,
  push = 1,
  rest = 0.55,
  autoFocus = false,
  logo,
  copy,
  glass = false,
  className = "",
}: DominoCodeProps) {
  const text = { ...defaultCopy, ...copy }
  const reduced = useReducedMotion() ?? false
  const id = React.useId()
  const [code, setCode] = React.useState(defaultValue.replace(/\D/g, "").slice(0, length))
  const [phase, setPhase] = React.useState<Phase>("idle")
  const [note, setNote] = React.useState<{ tone: "bad" | "calm" | "hint"; say: string } | null>(null)
  const [focused, setFocused] = React.useState(false)
  const [left, setLeft] = React.useState(cooldown)
  /** True when the boxes have closed up into one bar. */
  const [locked, setLocked] = React.useState(false)
  /** Where on the button the check mark landed, in pixels from its left side. Null until it lands. */
  const [landed, setLanded] = React.useState<number | null>(null)
  /** True while the boxes fall. The words wait until the digits are out of the way. */
  const [hush, setHush] = React.useState(false)
  /** True when the check takes long enough to say so. A fast check changes no words. */
  const [slow, setSlow] = React.useState(false)
  /** True while the boxes get up again. The field is open by then, so nobody has to wait for the last box. */
  const [rising, setRising] = React.useState(false)

  const card = React.useRef<HTMLFormElement>(null)
  const input = React.useRef<HTMLInputElement>(null)
  const boxes = React.useRef<(HTMLSpanElement | null)[]>([])
  const alive = React.useRef(true)
  const frame = React.useRef(0)
  const air = React.useRef<HTMLSpanElement>(null)
  const wraps = React.useRef<(HTMLSpanElement | null)[]>([])
  const glow = React.useRef<HTMLSpanElement>(null)
  /** True from the moment a code is sent until its answer has played out. */
  const going = React.useRef(false)
  /** The code as it is now, for the moment the boxes are up again. */
  const latest = React.useRef(code)
  latest.current = code
  /** How many wrong codes there were. The first fall takes its time, the later ones are shorter and scatter differently. */
  const misses = React.useRef(0)

  React.useEffect(() => {
    alive.current = true
    if (autoFocus && !onTouchScreen()) input.current?.focus({ preventScroll: true })
    return () => {
      alive.current = false
      cancelAnimationFrame(frame.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  React.useEffect(() => {
    if (left <= 0) return
    const timer = setTimeout(() => setLeft((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [left])

  const wait = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000))

  /** A short wash of colored light over the card, from the spot where something hit. */
  const flare = (x: number, y: number, color: string) => {
    const el = glow.current
    if (!el) return
    el.style.background = `radial-gradient(circle at ${x.toFixed(0)}px ${y.toFixed(0)}px, color-mix(in oklab, ${color} 44%, transparent), transparent 72%)`
    el.style.boxShadow = `inset 0 0 0 1.5px color-mix(in oklab, ${color} 85%, transparent), 0 0 44px color-mix(in oklab, ${color} 40%, transparent)`
    el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 0 }], { duration: 520, easing: "ease-out" })
  }

  /**
   * The fall. The first box leans back and tips. Each box turns around its bottom right corner, and a box starts to fall when
   * the one before it lands on it. A box can never pass through the next one, and the last one lands on the edge of the card,
   * which stops everything for a moment and then tips the card itself, like one more domino. Every knock flashes, throws
   * sparks and throws the digit out of its box. The digits are small solid things: they bounce
   * off the card, off each other and off anything marked `data-solid`, and lie where they land.
   * `after` runs when the boxes lie still. Then the digits go, and the boxes get up again, the last one first.
   */
  const topple = (value: string, after: () => void) =>
    new Promise<void>((done) => {
      const form = card.current!
      const layer = air.current!
      const size = sizer(form)
      const els = boxes.current.slice(0, length).filter((el): el is HTMLSpanElement => !!el)
      const n = els.length
      const first = size(els[0])
      const w = first.width
      const h = first.height
      const g = n > 1 ? size(els[1]).left - first.right : 8
      const room = size(layer)
      const foot = (i: number) => w + i * (w + g)
      const wall = Math.max(foot(n - 1) + 4, room.right - first.left)
      const solid = [...form.querySelectorAll("[data-solid]")].map((el) => {
        const r = size(el)
        return { el, left: r.left - room.left, right: r.right - room.left, top: r.top - room.top, bottom: r.bottom - room.top }
      })
      /** Where a corner of a box is, in the pixels of the air layer. */
      const inAir = ([x, y]: Point): Point => [first.left - room.left + x, first.top - room.top + h + y]
      const angle = new Array<number>(n).fill(0)
      const speed = new Array<number>(n).fill(0)
      const falling = new Array<boolean>(n).fill(false)
      const thrown = new Array<boolean>(n).fill(false)
      const loose: Loose[] = []
      const miss = misses.current++
      const lie = miss ? rest * 0.45 : rest
      /** How far box i can turn before it meets the next box or the edge of the card. */
      const limit = (i: number) => {
        const space = wall - foot(i)
        let most = space >= h ? Math.PI / 2 : Math.asin(Math.max(0, space) / h)
        if (i === n - 1) return most
        const next = corners(foot(i + 1), angle[i + 1], w, h)
        let least = 0
        if (apart(corners(foot(i), most, w, h), next)) return most
        for (let k = 0; k < 14; k++) {
          const middle = (least + most) / 2
          if (apart(corners(foot(i), middle, w, h), next)) least = middle
          else most = middle
        }
        return least
      }
      const draw = () => {
        els.forEach((el, i) => (el.style.transform = angle[i] ? `rotate(${angle[i]}rad)` : ""))
        for (const d of loose) d.el.style.transform = `translate(${d.x}px,${d.y}px) translate(-50%,-50%) rotate(${d.turn}rad) scale(${d.size})`
      }
      const hit = (i: number) => {
        falling[i] = true
        els[i].dataset.hit = "true"
        // It glows for a moment where it was hit, then it is red.
        els[i].animate([{ backgroundColor: hot, borderColor: hot }, { backgroundColor: hot, borderColor: hot, offset: 0.3 }, {}], { duration: 190, easing: "ease-out" })
      }
      /** The knock throws the digit up and out of box i. */
      const throwOut = (i: number) => {
        thrown[i] = true
        const inBox = els[i].querySelector<HTMLElement>("[data-digit]")
        if (!value[i] || !inBox) return
        inBox.style.visibility = "hidden"
        const el = document.createElement("span")
        el.textContent = value[i]
        el.className = "absolute top-0 left-0 text-[26px] leading-none font-semibold text-destructive tabular-nums will-change-transform"
        layer.appendChild(el)
        el.animate([{ color: hot }, { color: "var(--destructive)" }], { duration: 520, easing: "ease-out" })
        const a = SCATTER[(i + miss) % SCATTER.length]
        const b = SCATTER[(i + miss + 3) % SCATTER.length]
        const x = first.left - room.left + foot(i) - w / 2
        // A digit is never thrown further than the end of the thing it should land on.
        const reach = solid[0] ? Math.max(0, solid[0].right - 44 - x) / 0.7 : Infinity
        loose.push({
          el,
          x,
          y: first.top - room.top + h / 2,
          vx: Math.min(10 + 95 * a + 14 * speed[i], reach),
          vy: -(400 + 150 * b),
          turn: 0,
          spin: 4 + 7 * a,
          size: 1,
          gone: -1,
        })
      }
      /** One small step for the loose digits. */
      const fly = () => {
        const bounce = (d: Loose, nx: number, ny: number, depth: number, on?: Element) => {
          d.x += nx * depth
          d.y += ny * depth
          const into = d.vx * nx + d.vy * ny
          if (into >= 0) return
          // A digit that lands hard on something presses it down for a moment.
          if (on && ny < -0.9 && into < -160) on.animate([{ transform: "translateY(2.5px)" }, { transform: "none" }], { duration: 170, easing: "ease-out" })
          const back = -into * (into < -70 ? 1.42 : 1)
          d.vx += nx * back
          d.vy += ny * back
          if (ny < -0.9) {
            // It landed on something flat: it rolls and slows down.
            d.vx = Math.sign(d.vx) * Math.max(0, Math.abs(d.vx) - 260 * STEP)
            d.spin += (d.vx / R - d.spin) * 0.2
          }
        }
        for (const d of loose) {
          d.vy += 2100 * STEP
          d.x += d.vx * STEP
          d.y += d.vy * STEP
          d.turn += d.spin * STEP
          if (d.x < R) bounce(d, 1, 0, R - d.x)
          if (d.x > room.width - R) bounce(d, -1, 0, d.x - room.width + R)
          if (d.y < R) bounce(d, 0, 1, R - d.y)
          if (d.y > room.height - R) bounce(d, 0, -1, d.y - room.height + R)
          for (const s of solid) {
            const k = Math.min(8, (s.bottom - s.top) / 2)
            const cx = Math.min(s.right - k, Math.max(s.left + k, d.x))
            const cy = Math.min(s.bottom - k, Math.max(s.top + k, d.y))
            const gap = Math.hypot(d.x - cx, d.y - cy)
            if (gap === 0 || gap >= k + R) continue
            bounce(d, (d.x - cx) / gap, (d.y - cy) / gap, k + R - gap, s.el)
          }
        }
        for (let i = 0; i < loose.length; i++)
          for (let j = i + 1; j < loose.length; j++) {
            const a = loose[i]
            const b = loose[j]
            const dx = b.x - a.x
            const dy = b.y - a.y
            const gap = Math.hypot(dx, dy)
            if (gap === 0 || gap >= 2 * R) continue
            const nx = dx / gap
            const ny = dy / gap
            const half = (2 * R - gap) / 2
            a.x -= nx * half
            a.y -= ny * half
            b.x += nx * half
            b.y += ny * half
            const into = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny
            if (into >= 0) continue
            const back = (-into * 1.4) / 2
            a.vx -= nx * back
            a.vy -= ny * back
            b.vx += nx * back
            b.vy += ny * back
          }
      }
      const clean = () => {
        angle.fill(0)
        loose.length = 0
        draw()
        layer.replaceChildren()
        form.style.translate = ""
        form.style.rotate = ""
        form.style.transformOrigin = ""
        els.forEach((el) => {
          delete el.dataset.hit
          el.style.transformOrigin = ""
          const inBox = el.querySelector<HTMLElement>("[data-digit]")
          if (inBox) inBox.style.visibility = ""
        })
        done()
      }
      hit(0)
      const STEP = 1 / 240
      const WIND = 0.2
      let last = performance.now()
      let spare = 0
      let calm = 0
      let clock = 0
      /** How far the card is pushed to the side, and how fast it moves. */
      let shove = 0
      let shoveSpeed = 0
      /** How far the card itself is tipped up on its right corner, and how fast it turns. */
      let tilt = 0
      let tiltSpeed = 0
      /** Seconds that everything still stands still after the hardest hit. */
      let freeze = 0
      form.style.transformOrigin = "100% 100%"
      /** wind up, fall, lie, then rise. */
      let stage: "wind" | "fall" | "lie" | "rise" = "wind"
      let from: number[] = []
      els[0].style.transformOrigin = "0% 100%"
      const run = (now: number) => {
        if (!alive.current) return clean()
        const dt = Math.max(0, Math.min(0.05, (now - last) / 1000))
        last = now
        if (freeze > 0) {
          freeze -= dt
          return void (frame.current = requestAnimationFrame(run))
        }
        clock += dt
        spare += dt
        let moving = false
        while (spare >= STEP) {
          spare -= STEP
          if (stage === "fall") {
            for (let i = 0; i < n; i++) {
              if (!falling[i]) continue
              speed[i] += 17 * (0.3 + Math.sin(angle[i])) * STEP
              angle[i] += speed[i] * STEP
              if (!thrown[i] && angle[i] > 0.09) throwOut(i)
            }
            for (let i = n - 1; i >= 0; i--) {
              const most = limit(i)
              if (angle[i] <= most) continue
              angle[i] = most
              if (i === n - 1) {
                if (speed[i] > 1.2) {
                  // The last box lands on the edge of the card. The card takes the hit, and what lies loose jumps.
                  const hard = Math.min(1, speed[i] / 4)
                  const [x, y] = inAir(corners(foot(i), most, w, h)[2])
                  if (hard > 0.5 && !tilt) {
                    freeze = 0.06
                    spare = 0
                    tiltSpeed = 0.5 * hard
                    flare(x, y, "var(--destructive)")
                    els[i].animate([{ backgroundColor: hot, borderColor: hot }, { backgroundColor: hot, borderColor: hot, offset: 0.4 }, {}], { duration: 240, easing: "ease-out" })
                  }
                  burst(layer, x, y, Math.round(9 * hard), hot, -Math.PI / 2 - 0.6, 1.8, 78 * hard)
                  shoveSpeed += 330 * hard
                  for (const d of loose) {
                    d.vy -= 170 * hard
                    // The ones near the edge are not pushed on, or they would roll off the end.
                    if (!solid[0] || d.x < solid[0].right - 100) d.vx += 60 * hard
                  }
                  speed[i] = -speed[i] * 0.24
                } else speed[i] = 0
              } else {
                if (!falling[i + 1]) {
                  const [x, y] = inAir(corners(foot(i), most, w, h)[2])
                  burst(layer, x, y, 5, hot, -0.95, 1.5, 44)
                  hit(i + 1)
                  speed[i + 1] = Math.max(1.3, speed[i] * 0.8)
                }
                speed[i] = Math.min(speed[i], Math.max(0, speed[i + 1]))
              }
            }
            if (falling.some((f) => !f) || speed.some((v) => Math.abs(v) > 0.2)) moving = true
          }
          fly()
          if (stage === "fall" && clock < 0.95 && loose.some((d) => Math.hypot(d.vx, d.vy) > 45)) moving = true
          shoveSpeed += (-1700 * shove - 24 * shoveSpeed) * STEP
          shove += shoveSpeed * STEP
          if (tilt > 0 || tiltSpeed > 0) {
            // The card stands on its right corner for a moment and drops back. The thud makes the digits jump.
            tiltSpeed -= 3.2 * STEP
            tilt += tiltSpeed * STEP
            if (tilt <= 0) {
              tilt = 0
              if (tiltSpeed < -0.12) {
                for (const d of loose) d.vy -= 95
                tiltSpeed = -tiltSpeed * 0.28
              } else tiltSpeed = 0
            }
          }
        }
        if (stage === "wind") {
          // The first box leans back on its other corner before it goes.
          const u = Math.min(1, clock / WIND)
          els[0].style.transform = `rotate(${-0.13 * Math.sin(Math.PI * u) ** 1.4}rad)`
          form.style.translate = ""
          if (u < 1) return void (frame.current = requestAnimationFrame(run))
          els[0].style.transformOrigin = ""
          speed[0] = 2.1 * push
          stage = "fall"
          clock = 0
        } else if (stage === "fall") {
          calm = moving ? 0 : calm + dt
          if (calm > 0.1 || clock > 3) {
            stage = "lie"
            clock = 0
          }
        } else if (stage === "lie") {
          if (clock >= lie) {
            stage = "rise"
            clock = 0
            from = angle.slice()
            loose.forEach((d, i) => (d.gone = -0.03 * i))
            after()
          }
        } else {
          // The last box gets up first and pushes the others back up.
          let open = false
          for (let i = n - 1; i >= 0; i--) {
            const u = Math.min(1, Math.max(0, (clock - (n - 1 - i) * 0.055) / 0.44))
            const eased = 1 - (1 - u) ** 3
            angle[i] = Math.min(from[i] * (1 - eased), i === n - 1 ? Math.PI : limit(i))
            if (u < 1) open = true
          }
          for (const d of loose) {
            d.gone += dt
            d.size = 1 - Math.min(1, Math.max(0, d.gone / 0.2)) ** 2
            if (d.size > 0) open = true
          }
          if (!open) return clean()
        }
        form.style.translate = Math.abs(shove) > 0.05 ? `${shove.toFixed(2)}px 0` : ""
        form.style.rotate = tilt > 0.0003 ? `${tilt.toFixed(4)}rad` : ""
        draw()
        frame.current = requestAnimationFrame(run)
      }
      frame.current = requestAnimationFrame(run)
    })

  /**
   * The right code. The first box leans back as if it would fall again, but the boxes close up from both ends instead: each one
   * clicks onto the next, and the two halves meet in the middle. The bar they make lifts off its line and comes down on the
   * first thing marked `data-solid`, which is the button, like a rubber stamp. Everything stops for a moment, the card takes
   * the hit, and green spreads over the button from under the bar. Then the bar goes back up and the stamp is left behind.
   */
  const lock = () =>
    new Promise<void>((done) => {
      const form = card.current!
      const layer = air.current!
      const size = sizer(form)
      const els = boxes.current.slice(0, length).filter((el): el is HTMLSpanElement => !!el)
      const ws = wraps.current.slice(0, length).filter((el): el is HTMLSpanElement => !!el)
      const row = ws[0].parentElement as HTMLElement
      const n = els.length
      const first = size(els[0])
      const end = size(els[n - 1])
      const unit = n > 1 ? size(els[1]).left - first.right + 1 : 0
      const room = size(layer)
      const target = form.querySelector<HTMLElement>("[data-solid]")
      const solid = target ? size(target) : undefined
      /** How far the bar comes down: from its own line onto the middle of the button. */
      const travel = solid ? solid.top + solid.height / 2 - (first.top + first.height / 2) : first.height
      const centre = (first.left + end.right) / 2
      const mid = (n - 1) / 2
      // Seconds: the lean, one click, then the times after the clap at which the bar starts to lift, hangs, comes down,
      // stands still on the button, eases off and is back up.
      const LEAN = 0.2
      const CLICK = 0.085
      const lift = 0.1
      const hang = lift + 0.22
      const slam = hang + 0.05
      const stop = slam + 0.12
      const press = stop + 0.07
      const release = press + 0.08
      const up = release + 0.32
      /** How high the bar lifts, how far it turns on the way up, and how it lies on the button. */
      const HIGH = 16
      const TURN = -0.07
      const LIE = -0.044
      let last = performance.now()
      let clock = 0
      let clicks = 0
      let clap = -1
      let struck = false
      const strike = () => {
        const at = solid ? centre - solid.left : 0
        setLanded(at)
        if (!target || !solid) return
        const y = solid.top + solid.height / 2 - room.top
        const x = centre - room.left
        const half = (n * first.width) / 2
        target.querySelector("[data-flood]")?.animate([{ clipPath: `circle(0% at ${at}px 50%)` }, { clipPath: `circle(150% at ${at}px 50%)` }], { duration: 460, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" })
        target.animate([{ transform: "translateY(3px) scaleY(0.93)" }, { transform: "translateY(3px) scaleY(0.93)", offset: 0.45 }, { transform: "none" }], { duration: 340, easing: "ease-out" })
        form.animate([{ translate: "0 6px" }, { translate: "0 6px", offset: 0.22 }, { translate: "0 -1.5px", offset: 0.62 }, { translate: "0 0" }], { duration: 320, easing: "ease-out" })
        // Green is squeezed out at both ends of the bar.
        burst(layer, x - half, y, 6, good, Math.PI + 0.35, 1.3, 74)
        burst(layer, x + half, y, 6, good, -0.35, 1.3, 74)
        flare(x, y, good)
      }
      els[0].style.transformOrigin = "0% 100%"
      const run = (now: number) => {
        if (!alive.current) return done()
        const dt = Math.max(0, Math.min(0.05, (now - last) / 1000))
        last = now
        clock += dt
        if (clock < LEAN) {
          els[0].style.transform = `rotate(${-0.13 * Math.sin((Math.PI * clock) / LEAN) ** 1.4}rad)`
          return void (frame.current = requestAnimationFrame(run))
        }
        if (els[0].style.transformOrigin) {
          els[0].style.transform = ""
          els[0].style.transformOrigin = ""
        }
        // How far the outer boxes have come, counted in boxes.
        const p = Math.min(mid, (clock - LEAN) / CLICK)
        ws.forEach((el, i) => {
          const from = Math.min(i, n - 1 - i)
          const moved = Math.min(Math.max(0, p - from), Math.abs(mid - i)) * Math.sign(mid - i)
          el.style.transform = moved ? `translateX(${(moved * unit).toFixed(2)}px)` : ""
        })
        while (clicks < Math.ceil(mid) && p >= Math.min(clicks + 1, mid)) {
          // Box `clicks` from each end has reached its neighbour. Their touching corners become square.
          const a = clicks
          const b = n - 1 - clicks
          els[a].dataset.r = "true"
          els[Math.min(a + 1, b)].dataset.l = "true"
          els[b].dataset.l = "true"
          els[Math.max(b - 1, a)].dataset.r = "true"
          clicks++
        }
        if (p >= mid && clap < 0) {
          clap = clock
          setLocked(true)
        }
        if (clap >= 0) {
          const t = clock - clap
          // The clap squeezes the bar for a moment.
          const squeeze = Math.max(0, 1 - t / 0.16) ** 2
          let y = 0
          let turn = 0
          let wide = 1 - 0.04 * squeeze
          let tall = 1 + 0.08 * squeeze
          if (t >= lift && t < slam) {
            const u = 1 - (1 - Math.min(1, (t - lift) / (hang - lift))) ** 3
            y = -HIGH * u
            turn = TURN * u
            wide *= 1 + 0.04 * u
            tall *= 1 + 0.04 * u
          } else if (t >= slam && t < stop) {
            const u = ((t - slam) / (stop - slam)) ** 2
            y = -HIGH + (travel + HIGH) * u
            turn = TURN + (LIE - TURN) * u
            wide = tall = 1 + 0.04 * (1 - u)
          } else if (t >= stop) {
            if (!struck) {
              struck = true
              strike()
            }
            if (t < release) {
              // Flat on the button. Nothing moves while the hit sinks in, then the bar eases off.
              const u = t < press ? 0 : (t - press) / (release - press)
              y = travel
              turn = LIE
              wide = 1.05 - 0.03 * u
              tall = 0.88 + 0.07 * u
            } else {
              const u = 1 - (1 - Math.min(1, (t - release) / (up - release))) ** 3
              y = travel * (1 - u)
              turn = LIE * (1 - u)
              wide = 1.02 - 0.02 * u
              tall = 0.95 + 0.05 * u
            }
          }
          row.style.transform = y || turn || wide !== 1 || tall !== 1 ? `translateY(${y.toFixed(2)}px) rotate(${turn.toFixed(4)}rad) scale(${wide.toFixed(3)},${tall.toFixed(3)})` : ""
          if (t > up + 0.3) {
            row.style.transform = ""
            return done()
          }
        }
        frame.current = requestAnimationFrame(run)
      }
      frame.current = requestAnimationFrame(run)
    })

  const verify = async (value: string) => {
    if (going.current || value.length < length) return
    going.current = true
    setPhase("checking")
    setNote(null)
    // On a phone the keyboard closes now, so the boxes can be seen.
    if (onTouchScreen()) input.current?.blur()
    let ok: boolean | null
    const tooLong = setTimeout(() => alive.current && setSlow(true), 400)
    try {
      ;[ok] = await Promise.all([onVerify(value), wait(reduced ? 0 : 0.1)])
    } catch {
      ok = null
    }
    clearTimeout(tooLong)
    if (!alive.current) return
    setSlow(false)
    if (ok) {
      setPhase("right")
      if (reduced) {
        setLocked(true)
        setLanded(0)
        await wait(0.6)
      } else await lock()
      if (alive.current) onSuccess?.()
      return
    }
    if (ok === null) {
      going.current = false
      setNote({ tone: "bad", say: text.failed })
      setPhase("idle")
      return
    }
    setPhase("wrong")
    setNote({ tone: "bad", say: text.wrong })
    if (reduced) {
      boxes.current.forEach((el) => el && (el.dataset.hit = "true"))
      await wait(0.7)
      boxes.current.forEach((el) => el && delete el.dataset.hit)
      latest.current = ""
      setCode("")
    } else {
      setHush(true)
      await topple(value, () => {
        // The boxes get up now. The field opens at once, so the next code can be typed while they do.
        latest.current = ""
        setCode("")
        setHush(false)
        setRising(true)
      })
    }
    if (!alive.current) return
    going.current = false
    setRising(false)
    setPhase("idle")
    if (!onTouchScreen()) input.current?.focus({ preventScroll: true })
    // A whole new code was typed while the boxes got up.
    if (latest.current.length === length) verify(latest.current)
  }

  /** Puts new digits in the field, and sends them when the code is whole. */
  const enter = (next: string) => {
    setCode(next)
    if (note && note.tone !== "calm") setNote(null)
    if (next.length === length) verify(next)
  }

  const busy = phase !== "idle"
  const active = focused && !busy ? Math.min(code.length, length - 1) : -1
  const [untilTime, afterTime = ""] = text.resendIn.split("{time}")
  const middle = (length - 1) / 2
  /** The button is quiet until there is a whole code to send. It lights up while the code is sent, and goes dark again for the answer. */
  const armed = code.length === length && (phase === "idle" || phase === "checking")
  /** After a wrong code on a touch screen the keyboard is shut. The first box then shows where to tap. */
  const invite = !focused && !busy && !code && note?.tone === "bad"
  const label = landed !== null ? text.done : phase === "checking" && slow ? text.checking : text.submit
  // The ring is mixed toward the text color, so it can be seen on a light card too.
  const outline = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color-mix(in_oklab,var(--ring)_55%,var(--card-foreground))]"
  const link = `relative rounded-sm font-semibold text-card-foreground underline decoration-[color-mix(in_oklab,var(--card-foreground)_40%,transparent)] underline-offset-4 transition-[text-decoration-color] before:absolute before:-inset-x-2 before:-inset-y-3 before:content-[''] hover:decoration-current disabled:opacity-60 ${outline}`
  const glassShadow = "shadow-[inset_0_1px_0_0_color-mix(in_oklab,var(--card-foreground)_16%,transparent),0_0_0_1px_color-mix(in_oklab,var(--shadow-color,oklch(0_0_0))_28%,transparent),0_28px_64px_-16px_color-mix(in_oklab,var(--shadow-color,oklch(0_0_0))_60%,transparent)]"
  const soft = glass ? "text-card-foreground/80" : "text-muted-foreground"

  return (
    <form
      ref={card}
      noValidate
      data-phase={phase}
      onSubmit={(e) => {
        e.preventDefault()
        if (code.length === length) return void verify(code)
        input.current?.focus()
        if (!busy) setNote({ tone: "hint", say: text.incomplete.replace("{length}", String(length)) })
      }}
      aria-labelledby={`${id}-title`}
      style={
        glass
          ? {
              // Frosted glass: the page behind shows through as soft color, and the card stays dark enough to read.
              backgroundColor: mix("var(--card)", GLASS),
              backdropFilter: "blur(28px) saturate(1.2)",
              WebkitBackdropFilter: "blur(28px) saturate(1.2)",
              borderColor: mix("var(--card-foreground)", 14),
            }
          : undefined
      }
      className={`relative w-full max-w-96 rounded-[calc(var(--radius,0.625rem)*2)] border border-border bg-card p-6 text-card-foreground selection:bg-primary selection:text-primary-foreground ${glass ? glassShadow : "shadow-xl"} ${className}`}
    >
      {/* Everything on the card sits on one centre line, and the boxes keep free room on their right to fall into. */}
      <div className="relative grid justify-items-center text-center">
        {logo && <span className="mb-4 shrink-0">{logo}</span>}
        <h2 id={`${id}-title`} className="text-xl leading-tight font-semibold tracking-tight text-balance">
          {text.title}
        </h2>
        <p className={`mt-1.5 text-sm leading-snug text-pretty ${soft}`}>{text.description.replace("{length}", String(length))}</p>
      </div>

      <label htmlFor={`${id}-code`} className="sr-only">
        {text.label}
      </label>
      <div className={`relative mt-10 flex justify-center gap-[clamp(5px,2.4vw,10px)] will-change-transform ${phase === "right" ? "z-20" : ""}`}>
        {/* The real field lies over the boxes and is never drawn. The boxes show what is in it. */}
        <input
          ref={input}
          id={`${id}-code`}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d*"
          aria-invalid={note?.tone === "bad" || undefined}
          aria-describedby={`${id}-note`}
          readOnly={busy && !rising}
          value={code}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSelect={(e) => {
            // The cursor always stands after the last digit. Only "select all" is left alone, so the whole code can be replaced.
            const el = e.currentTarget
            if (el.selectionStart !== 0 || el.selectionEnd !== el.value.length) el.setSelectionRange(code.length, code.length)
          }}
          onPaste={(e) => {
            // A pasted code replaces what is there. It is never added to it.
            const next = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, length)
            if (!next || (busy && !rising)) return
            e.preventDefault()
            enter(next)
          }}
          onChange={(e) => enter(e.target.value.replace(/\D/g, "").slice(0, length))}
          className="absolute inset-0 z-10 h-full w-full cursor-text rounded-xl text-base opacity-0"
        />
        {Array.from({ length }, (_, i) => (
          <span
            key={i}
            ref={(el) => {
              wraps.current[i] = el
            }}
            className="relative min-w-0 flex-1 will-change-transform"
            style={{ maxWidth: 38, zIndex: length - i }}
          >
            <span
              ref={(el) => {
                boxes.current[i] = el
              }}
              className={`relative grid h-[58px] w-full origin-bottom-right place-items-center rounded-[var(--radius,0.625rem)] border bg-[color-mix(in_oklab,var(--background)_80%,transparent)] text-[26px] leading-none font-semibold tabular-nums transition-[border-color,background-color,color,border-radius] will-change-transform data-[hit=true]:border-destructive data-[hit=true]:bg-[color-mix(in_oklab,var(--destructive)_42%,var(--background))] data-[hit=true]:shadow-[0_0_18px_color-mix(in_oklab,var(--destructive)_42%,transparent)] data-[hit=true]:text-destructive data-[l=true]:rounded-l-none data-[r=true]:rounded-r-none ${phase === "right" ? "duration-100" : "duration-200"} ${i === active ? "border-card-foreground outline-2 outline-offset-2 outline-[color-mix(in_oklab,var(--ring)_55%,var(--card-foreground))]" : i === 0 && invite ? "border-card-foreground" : "border-[color-mix(in_oklab,var(--card-foreground)_50%,transparent)]"}`}
              style={
                // The green starts at the seam in the middle and runs out to both ends.
                locked ? { borderColor: good, backgroundColor: `color-mix(in oklab, ${good} 16%, var(--background))`, color: `color-mix(in oklab, ${good} 60%, var(--card-foreground))`, transitionDuration: "180ms", transitionDelay: `${Math.round(Math.abs(i - middle) * 45)}ms` } : undefined
              }
            >
              <AnimatePresence initial={false}>
                {code[i] && (
                  <motion.span
                    key="digit"
                    data-digit
                    initial={{ opacity: 0, y: reduced ? 0 : 7 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, transition: { duration: 0.12 } }}
                    transition={{ duration: 0.18, ease }}
                  >
                    {code[i]}
                  </motion.span>
                )}
              </AnimatePresence>
              {(i === active || (i === 0 && invite)) && !code[i] && (
                <motion.span
                  aria-hidden="true"
                  className="absolute h-7 w-0.5 rounded-full bg-primary"
                  animate={reduced || invite ? undefined : { opacity: [1, 1, 0, 0] }}
                  transition={{ duration: 1.06, times: [0, 0.5, 0.5, 1], repeat: Infinity, ease: "linear" }}
                />
              )}
            </span>
          </span>
        ))}
      </div>

      {/* Room for two lines is always kept free here, so the card never changes its height, however long the words are. */}
      <p
        id={`${id}-note`}
        role="status"
        className={`relative mt-0.5 grid h-10 place-items-center text-center text-sm leading-5 ${hush ? "opacity-0" : `transition-[color,opacity] duration-200 ${phase === "wrong" ? "delay-150" : ""}`}`}
        // The red is mixed toward the text color, so the words can be read on glass over any page.
        style={{ color: note?.tone === "bad" ? "color-mix(in oklab, var(--destructive) 72%, var(--card-foreground))" : glass ? mix("var(--card-foreground)", 80) : "var(--muted-foreground)" }}
      >
        {phase === "right" ? <span className="sr-only">{text.verified}</span> : <span className="line-clamp-2 text-balance">{note?.say}</span>}
      </p>

      <button
        type="submit"
        data-solid
        aria-disabled={busy || code.length < length}
        // The words change with a crossfade. The name is said once, not twice.
        aria-label={label}
        className={`relative mt-0.5 inline-flex h-11 w-full items-center justify-center gap-2 overflow-hidden rounded-[var(--radius,0.625rem)] px-4 text-sm font-semibold whitespace-nowrap transition-[background-color,box-shadow,color,scale] duration-200 active:scale-[0.985] ${outline} ${
          armed
            ? "bg-primary text-primary-foreground hover:bg-[color-mix(in_oklab,var(--primary)_88%,var(--card-foreground))]"
            : "bg-[color-mix(in_oklab,var(--background)_80%,transparent)] text-primary inset-shadow-[0_0_0_1px_color-mix(in_oklab,var(--primary)_62%,transparent)] hover:bg-[color-mix(in_oklab,var(--primary)_10%,var(--background))]"
        }`}
      >
        {/* The green that spreads from the spot where the check mark landed. */}
        <span
          aria-hidden="true"
          data-flood
          className="absolute inset-0"
          style={{ background: good, clipPath: `circle(${landed === null ? 0 : 150}% at ${landed ?? 0}px 50%)` }}
        />
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={phase === "checking" && slow ? "checking" : landed !== null ? "right" : "idle"}
            className="relative inline-flex max-w-full min-w-0 items-center gap-2"
            style={landed !== null ? { color: onGood } : undefined}
            initial={{ opacity: 0, y: reduced ? 0 : 12, filter: reduced ? "none" : "blur(3px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            exit={{ opacity: 0, y: reduced ? 0 : -12, filter: reduced ? "none" : "blur(3px)" }}
            transition={{ duration: 0.3, ease }}
          >
            {landed !== null ? (
              // What the stamp leaves on the button: a frame, a tick and the word, a little askew.
              <span className="inline-flex max-w-full min-w-0 -rotate-[2.5deg] items-center gap-1 rounded-[calc(var(--radius,0.625rem)*0.6)] border-2 border-current py-0.5 pr-3.5 pl-2.5 text-[15px] leading-6 font-bold tracking-[0.16em] uppercase">
                <CheckIcon />
                <span className="truncate">{text.done}</span>
              </span>
            ) : phase === "checking" && slow ? (
              <>
                {text.checking}
                {/* Three dots that take turns, so a slow check does not look stuck. */}
                <span aria-hidden="true" className="inline-flex gap-[3px]">
                  {[0, 1, 2].map((dot) => (
                    <motion.span key={dot} className="size-1 rounded-full bg-current" animate={reduced ? undefined : { opacity: [0.25, 1, 0.25] }} transition={{ duration: 0.9, delay: dot * 0.15, repeat: Infinity, ease: "easeInOut" }} />
                  ))}
                </span>
              </>
            ) : (
              text.submit
            )}
          </motion.span>
        </AnimatePresence>
      </button>

      {onResend && (
        // After the right code there is nothing left to resend. The row keeps its place, so the card keeps its height.
        <div aria-hidden={phase === "right" || undefined} className={`relative mt-5 text-center text-sm transition-opacity duration-200 ${soft} ${landed !== null ? "opacity-0" : ""}`}>
          {left > 0 ? (
            <span>
              {untilTime}
              {/* Only the digits keep a fixed width. The colon stays as narrow as it is. */}
              <span className="tabular-nums">{Math.floor(left / 60)}</span>:<span className="tabular-nums">{String(left % 60).padStart(2, "0")}</span>
              {afterTime}
            </span>
          ) : (
            <>
              {text.resendAsk}{" "}
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onResend()
                  setCode("")
                  setLeft(cooldown)
                  setNote({ tone: "calm", say: text.sent })
                  if (!onTouchScreen()) input.current?.focus({ preventScroll: true })
                }}
                className={link}
              >
                {text.resend}
              </button>
            </>
          )}
        </div>
      )}
      {onBack && (
        <div aria-hidden={phase === "right" || undefined} className={`relative mt-3 text-center text-sm transition-opacity duration-200 ${landed !== null ? "opacity-0" : ""}`}>
          <button type="button" disabled={busy} onClick={onBack} className={link}>
            {text.back}
          </button>
        </div>
      )}
      {/* The digits that are thrown out of the boxes fly in this layer. */}
      <span ref={air} aria-hidden="true" className="pointer-events-none absolute inset-0 z-30 overflow-hidden rounded-[inherit]" />
      {/* Colored light that washes over the card when something hits hard. */}
      <span ref={glow} aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 rounded-[inherit] opacity-0" />
    </form>
  )
}

export default DominoCode
