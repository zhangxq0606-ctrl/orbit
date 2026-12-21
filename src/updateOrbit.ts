import { available, type Id, type Item } from "./library";

export type UpdateScene = "quiet" | "ready" | "running" | "success" | "failure";

export function updateScene(row: Item): UpdateScene {
  if (row.started != null) return "running";
  if (row.failure) return "failure";
  if (row.done) return "success";
  if (row.phase === "queued") return "ready";
  return available(row) && row.skip !== row.remote?.version ? "ready" : "quiet";
}

const impact = 310;
const duration = 800;
const startAngle = -2.45;

// Integrate only visible time. Changing tools never replays a previous result.
export function createOrbit() {
  let tool: Id | undefined;
  let scene: UpdateScene = "quiet";
  let age = 0, angle = startAngle, approach = 0;
  let previous = 0;
  return (active: Id, next: UpdateScene, now: number, still: boolean) => {
    const reset = tool !== active || still;
    const dt = reset ? 0 : Math.max(0, now - previous);
    previous = now;
    if (reset || scene !== next) {
      const result = next === "success" || next === "failure";
      const hadComet = !reset && (scene === "ready" || scene === "running");
      age = result && !hadComet ? duration : 0;
      if (!hadComet || next === "ready") {
        angle = startAngle;
        approach = 0;
      }
      scene = next;
      tool = active;
    } else {
      age += dt;
    }
    if (scene === "quiet") return null;
    const success = scene === "success";
    const failed = scene === "failure";
    if ((success || failed) && age >= duration) return null;

    // A holding orbit, never a time-based estimate of installation progress.
    if (scene === "running") approach = 1 - Math.exp(-age / 1800);
    const dive = success ? Math.min(1, age / impact) : 0;
    const pulse = Math.max(0, (age - impact) / (duration - impact));
    if (!failed) angle += Math.min(dt, 80) * (0.00038 + approach * 0.001 + dive * 0.006);
    return {
      angle,
      approach,
      dive,
      amber: failed ? 1 - age / duration : 0,
      wave: success ? pulse : 0,
      flash: success && age >= impact ? (1 - pulse) ** 3 : 0,
    };
  };
}

type Orbit = NonNullable<ReturnType<ReturnType<typeof createOrbit>>>;

// The canvas is already centred and tilted with the accretion disk.
export function drawOrbit(ctx: CanvasRenderingContext2D, orbit: Orbit, scale: number, rgb: string) {
  const { angle, approach, dive, amber, wave } = orbit;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.globalCompositeOperation = "lighter";
  if (wave > 0) {
    ctx.strokeStyle = `rgba(${rgb},${0.62 * (1 - wave) ** 2})`;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.arc(0, 0, 52 + 156 * (1 - (1 - wave) ** 2), 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const color = amber ? "255,163,64" : rgb;
    const rx = 103 - 36 * approach;
    const ry = 72 - 12 * approach;
    const ox = Math.cos(angle) * rx, oy = Math.sin(angle) * ry;
    // Meet the circular rim at impact regardless of orbital inclination.
    const radius = 1 - dive ** 2 * (1 - 49 / Math.hypot(ox, oy));
    const x = ox * radius, y = oy * radius;
    const length = 0.45 + approach * 0.23;
    const opacity = amber || Math.min(1, (1 - dive) * 6);
    ctx.globalAlpha = opacity;
    ctx.lineCap = "round";
    if (amber) {
      ctx.strokeStyle = "rgba(255,167,68,.7)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      const span = (1 - amber) * 1.6;
      ctx.ellipse(0, 0, rx, ry, 0, angle - span, angle + span);
      ctx.stroke();
    }
    const end = angle - length;
    const tail = ctx.createLinearGradient(rx * Math.cos(end), ry * Math.sin(end), x, y);
    tail.addColorStop(0, `rgba(${color},0)`);
    tail.addColorStop(1, `rgba(${color},.92)`);
    ctx.strokeStyle = tail;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.moveTo(rx * Math.cos(end), ry * Math.sin(end));
    ctx.quadraticCurveTo(
      ox + rx * Math.sin(angle) * length / 2,
      oy - ry * Math.cos(angle) * length / 2,
      x, y,
    );
    ctx.stroke();
    const halo = ctx.createRadialGradient(x, y, 0, x, y, 12);
    halo.addColorStop(0, "white");
    halo.addColorStop(.22, `rgba(${color},.8)`);
    halo.addColorStop(1, `rgba(${color},0)`);
    ctx.fillStyle = halo;
    ctx.fillRect(x - 12, y - 12, 24, 24);
    ctx.fillStyle = "white";
    ctx.beginPath();
    ctx.arc(x, y, 2.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
