const DEG = Math.PI / 180
const DAY_MS = 86400000
const norm360 = (deg) => ((deg % 360) + 360) % 360

/**
 * 太阳地心方向（ECEF 单位向量）。NOAA 简化算法：
 * 太阳黄经 → 赤经赤纬 → 格林尼治恒星时 → 直下点经纬度。
 * @param {number} utcMs UTC 毫秒时间戳
 * @param {{x:number,y:number,z:number}} [out] 就地写入目标
 * @returns {{x:number,y:number,z:number,declination:number,subsolarLongitude:number}}
 *   declination / subsolarLongitude 单位为度。
 */
export function sunDirectionEcef(utcMs, out = { x: 0, y: 0, z: 0 }) {
  const ms = Number.isFinite(utcMs) ? utcMs : Date.now()
  // 儒略日相对 J2000.0 的日数与世纪数
  const d = ms / DAY_MS + 2440587.5 - 2451545.0
  const T = d / 36525

  const L0 = norm360(280.46646 + 36000.76983 * T + 0.0003032 * T * T)
  const M = norm360(357.52911 + 35999.05029 * T - 0.0001537 * T * T)
  const Mrad = M * DEG
  const C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(Mrad)
    + (0.019993 - 0.000101 * T) * Math.sin(2 * Mrad)
    + 0.000289 * Math.sin(3 * Mrad)
  const trueLong = L0 + C
  const omega = 125.04 - 1934.136 * T
  const omegaRad = omega * DEG
  // 视黄经（光行差 + 章动修正）
  const lambda = (trueLong - 0.00569 - 0.00478 * Math.sin(omegaRad)) * DEG
  // 黄赤交角（含章动修正）
  const eps0 = 23 + (26 + (21.448 - 46.815 * T - 0.00059 * T * T + 0.001813 * T * T * T) / 60) / 60
  const eps = (eps0 + 0.00256 * Math.cos(omegaRad)) * DEG

  const declination = Math.asin(Math.sin(eps) * Math.sin(lambda))
  const rightAscension = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda))

  // 格林尼治平恒星时（度）+ 赤经章动 → 视恒星时
  const gmst = norm360(280.46061837 + 360.98564736629 * d + 0.000387933 * T * T - T * T * T / 38710000)
  const nutationDeg = -0.00478 * Math.sin(omegaRad)
  const gast = gmst + nutationDeg * Math.cos(eps)

  // 直下点经度 = 赤经 - 视恒星时；纬度 = 赤纬
  let subsolarLongitude = (rightAscension / DEG - gast) % 360
  if (subsolarLongitude > 180) subsolarLongitude -= 360
  if (subsolarLongitude < -180) subsolarLongitude += 360

  const lonRad = subsolarLongitude * DEG
  const cosDecl = Math.cos(declination)
  out.x = cosDecl * Math.cos(lonRad)
  out.y = cosDecl * Math.sin(lonRad)
  out.z = Math.sin(declination)
  out.declination = declination / DEG
  out.subsolarLongitude = subsolarLongitude
  return out
}
