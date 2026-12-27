"""Realistic hero scenes (chase cam, drone, loading dock) for day (light) and night (dark).
build(theme) -> (sceneA, sceneB, sceneC) SVG strings. Shared by the design canvas and the RoadHand app."""
import random

VX, VY = 504, 132

DAY = dict(
    p='lt', night=False,
    sky=('#5b93cf', '#8fbbe3', '#cfe0ec', '#e9ece9'), glow=('#ffffff', .45),
    tree_far='#7f948d', tree_near='#56695a', ground='#7b8a5a', far_road='#62646a',
    road=('#5d5f65', '#74767c'), noise=.07, paint=.92, beam=0,
    alu=('#a9afb7', '#d3d8de', '#e6e9ed', '#cfd4da', '#9da3ab'), frame='#868b93', top='#9095a0', seam='#6b7078',
    hinge='#7a7f87', rod='#e9ecef', keeper='#9a9fa7', sheen=('#ffffff', .30, '#ff3040', 0),
    tail_glow=0, ground_glow=0, shadow=.5, vig=.18, tire='#1b1b1e', flap='#202023', sill='#3a3d42', icc='#2a2c31',
    tl_anim=False,
    # drone
    b_ground='#6c8450', b_tree='#4a6338', b_road='#55575c', b_median='#6f7a52', b_pool=0, b_beam=0, b_line='#efede6',
    # dock
    c_sky='#9ec3e6', c_wall=('#bdb6aa', '#ada597'), c_door=('#9aa0a8', '#7e848c'), c_inside=('#6b5a44', '#4a3d2e'),
    c_cone=0, c_lot=('#6c6e73', '#7b7d82'), c_gap='#4a4c52', c_band='#8f8a80', c_num='#3a3c42', c_bumper='#1a1a1c', c_lamp='#d8d4c8',
)
NIGHT = dict(
    p='dk', night=True,
    sky=('#05070f', '#10152a', '#2a2236', '#4a3640'), glow=('#ffb070', .22),
    tree_far='#141621', tree_near='#0b0c12', ground='#0c0d10', far_road='#121317',
    road=('#15161a', '#26272c'), noise=.09, paint=.75, beam=.30,
    alu=('#7f858e', '#a7adb5', '#b9bec5', '#a2a8b0', '#737981'), frame='#5d626a', top='#6c717a', seam='#3c4047',
    hinge='#4a4e55', rod='#c4c8ce', keeper='#7b8088', sheen=('#cfd8ff', .16, '#ff3040', .22),
    tail_glow=.45, ground_glow=.07, shadow=.7, vig=.55, tire='#0d0d0f', flap='#121214', sill='#202226', icc='#141518',
    tl_anim=True,
    b_ground='#0f1410', b_tree='#0c120d', b_road='#18191d', b_median='#121315', b_pool=.22, b_beam=.38, b_line='#d9d6cf',
    c_sky='#07090f', c_wall=('#23252b', '#2f3138'), c_door=('#5a5f68', '#3c4048'), c_inside=('#f4cf8a', '#b88a4a'),
    c_cone=.28, c_lot=('#16171b', '#202126'), c_gap='#1b1c20', c_band='#3a3c43', c_num='#d9d6cf', c_bumper='#0b0b0c', c_lamp='#ffd28a',
)


def ray(bx, by, t):
    return VX + (bx - VX) * t, VY + (by - VY) * t


def dash_poly(bx, by, t0, t1, w0):
    x0, y0 = ray(bx, by, t0); x1, y1 = ray(bx, by, t1)
    return f'{x0-w0*t0:.1f},{y0:.1f} {x0+w0*t0:.1f},{y0:.1f} {x1+w0*t1:.1f},{y1:.1f} {x1-w0*t1:.1f},{y1:.1f}'


def treeline(base, amp, step, seed):
    r = random.Random(seed); pts = [f'M-20 {base}']; x = -20
    while x < 1030:
        x += r.uniform(step * .5, step * 1.4)
        pts.append(f'L{x:.0f} {base - r.uniform(0, amp):.0f}')
    pts.append(f'L1030 {base+40} L-20 {base+40}Z')
    return ' '.join(pts)


def scene_a(T):
    p = T['p']; rnd = random.Random(7)
    if T['night']:
        stars = ''.join(
            f'<circle cx="{rnd.uniform(0,1008):.0f}" cy="{rnd.uniform(4,110):.0f}" r="{rnd.choice([.6,.8,1,1.2]):.1f}" fill="#fff" opacity="{rnd.uniform(.25,.8):.2f}"'
            + (f' style="animation: dk-tw {rnd.uniform(3,7):.1f}s ease-in-out {-rnd.uniform(0,6):.1f}s infinite"' if rnd.random() < .35 else '') + '/>'
            for _ in range(70))
        sky_obj = (f'<g>{stars}</g><circle cx="920" cy="96" r="60" fill="url(#{p}-orb)"/>'
                   '<circle cx="920" cy="96" r="13" fill="#e6e8ee"/><circle cx="916" cy="93" r="3" fill="#c9ccd6" opacity=".6"/><circle cx="924" cy="100" r="2" fill="#c9ccd6" opacity=".5"/>'
                   f'<g style="animation: dk-cloud 90s linear infinite" opacity=".55"><ellipse cx="200" cy="70" rx="160" ry="7" fill="#2a3048" filter="url(#{p}-soft)"/><ellipse cx="760" cy="62" rx="120" ry="5" fill="#39405c" filter="url(#{p}-soft)"/></g>')
        orb = ('#dfe4f0', .35)
        city = ''.join(f'<circle cx="{rnd.uniform(560,980):.0f}" cy="{rnd.uniform(126,131):.1f}" r="{rnd.uniform(.5,1.1):.1f}" fill="{rnd.choice(["#ffd9a0","#ffe9c8","#fff4e0","#ffb870"])}" opacity="{rnd.uniform(.4,.9):.2f}"/>' for _ in range(55))
    else:
        sky_obj = (f'<circle cx="900" cy="70" r="110" fill="url(#{p}-orb)"/><circle cx="900" cy="70" r="20" fill="#fffdf4"/>'
                   f'<g style="animation: dk-cloud 120s linear infinite">'
                   f'<g filter="url(#{p}-soft)" fill="#ffffff" opacity=".9"><ellipse cx="160" cy="58" rx="120" ry="16"/><ellipse cx="210" cy="46" rx="70" ry="16"/><ellipse cx="620" cy="40" rx="150" ry="14"/><ellipse cx="680" cy="30" rx="80" ry="14"/></g>'
                   f'<g filter="url(#{p}-soft)" fill="#ffffff" opacity=".6"><ellipse cx="420" cy="90" rx="120" ry="8"/><ellipse cx="880" cy="104" rx="90" ry="6"/></g></g>')
        orb = ('#fff6d8', .65)
        city = ''
    lane = ''
    for bx in (262, 746):
        for k in range(4):
            lane += f'<polygon class="ch-d" points="{dash_poly(bx,340,.58,.68,4)}" fill="#f2f0ea" opacity="{T["paint"]+.08:.2f}" style="animation-delay: {-k*.55:.2f}s"/>'
    for bx, col in ((262, '#f4f1ea'), (746, '#f4f1ea'), (60, '#ffb020'), (950, '#f4f1ea')):
        for k in range(3):
            x, y = ray(bx, 340, .62)
            lane += f'<circle class="ch-d" cx="{x:.1f}" cy="{y:.1f}" r="1.6" fill="{col}" style="animation-delay: {-k*.73-.3:.2f}s"/>'
    for k in range(3):
        x, y = ray(1010, 330, .6)
        lane += f'<g class="ch-d" style="animation-delay: {-k*.73-.1:.2f}s"><rect x="{x-1.2:.1f}" y="{y-18:.1f}" width="2.4" height="18" fill="#2a2c31"/><rect x="{x-1.2:.1f}" y="{y-17:.1f}" width="2.4" height="4" fill="#f4f1ea"/></g>'
    onc = ''
    for d in (0, -1.1):
        x, y = ray(-260, 300, .5)
        if T['night']:
            onc += (f'<g class="ch-d" style="animation-delay: {d}s"><circle cx="{x-6:.1f}" cy="{y:.1f}" r="5" fill="#fff6dc" opacity=".35" filter="url(#{p}-bloom)"/><circle cx="{x+6:.1f}" cy="{y:.1f}" r="5" fill="#fff6dc" opacity=".35" filter="url(#{p}-bloom)"/>'
                    f'<circle cx="{x-6:.1f}" cy="{y:.1f}" r="1.6" fill="#fff"/><circle cx="{x+6:.1f}" cy="{y:.1f}" r="1.6" fill="#fff"/></g>')
        else:
            onc += (f'<g class="ch-d" style="animation-delay: {d}s"><rect x="{x-9:.1f}" y="{y-7:.1f}" width="18" height="10" rx="2.5" fill="{"#3b4a63" if d==0 else "#c9ccd0"}"/>'
                    f'<rect x="{x-7:.1f}" y="{y-6:.1f}" width="14" height="3.5" rx="1" fill="#1d2633"/><rect x="{x-9:.1f}" y="{y+3:.1f}" width="18" height="2" fill="#000" opacity=".35"/></g>')
    tape = ''.join(f'<rect x="{404+i*12.5:.1f}" y="281" width="12.5" height="5" fill="{"#c8102e" if i%2==0 else "#e8e6e1"}"/>' for i in range(16))
    icc = ''.join(f'<rect x="{422+i*10.5:.1f}" y="301" width="10.5" height="4" fill="{"#c8102e" if i%2==0 else "#e8e6e1"}"/>' for i in range(16))
    ribs = ''.join(f'<line x1="{x}" y1="112" x2="{x}" y2="279" stroke="#000" stroke-opacity=".07" stroke-width="1"/>' for x in range(416, 604, 12))
    tlc = ' class="dk-tl"' if T['tl_anim'] else ''
    tl_on = '#ff2a3a' if T['night'] else '#c8202e'
    tl = ''.join(f'<circle cx="{x}" cy="291" r="4.2" fill="#3a0a10"/><circle cx="{x}" cy="291" r="3.4" fill="{tl_on}"{tlc}/>' for x in (418, 432, 446, 562, 576, 590))
    a = T['alu']; sh = T['sheen']
    sun_shadow = '' if T['night'] else '<polygon points="404,330 604,330 700,338 470,338" fill="#000" opacity=".18"/>'
    return f'''<svg viewBox="0 0 1008 340" width="1008" height="340" preserveAspectRatio="xMidYMid slice" style="position: absolute; inset: 0; width: 100%; height: 100%" role="img" aria-label="Highway chase view behind a RoadHand reefer trailer">
<defs>
<linearGradient id="{p}-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{T['sky'][0]}"/><stop offset=".55" stop-color="{T['sky'][1]}"/><stop offset=".92" stop-color="{T['sky'][2]}"/><stop offset="1" stop-color="{T['sky'][3]}"/></linearGradient>
<linearGradient id="{p}-glow" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{T['glow'][0]}" stop-opacity="0"/><stop offset="1" stop-color="{T['glow'][0]}" stop-opacity="{T['glow'][1]}"/></linearGradient>
<radialGradient id="{p}-orb"><stop offset="0" stop-color="{orb[0]}" stop-opacity="{orb[1]}"/><stop offset="1" stop-color="{orb[0]}" stop-opacity="0"/></radialGradient>
<linearGradient id="{p}-road" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{T['road'][0]}"/><stop offset="1" stop-color="{T['road'][1]}"/></linearGradient>
<linearGradient id="{p}-beam" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#fff0cf" stop-opacity="{T['beam']}"/><stop offset="1" stop-color="#fff0cf" stop-opacity="0"/></linearGradient>
<linearGradient id="{p}-alu" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="{a[0]}"/><stop offset=".18" stop-color="{a[1]}"/><stop offset=".5" stop-color="{a[2]}"/><stop offset=".82" stop-color="{a[3]}"/><stop offset="1" stop-color="{a[4]}"/></linearGradient>
<linearGradient id="{p}-sheen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{sh[0]}" stop-opacity="{sh[1]}"/><stop offset=".4" stop-color="{sh[0]}" stop-opacity="0"/><stop offset=".85" stop-color="{sh[2]}" stop-opacity="0"/><stop offset="1" stop-color="{sh[2]}" stop-opacity="{sh[3]}"/></linearGradient>
<radialGradient id="{p}-vig" cx=".5" cy=".55" r=".75"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="{T['vig']}"/></radialGradient>
<filter id="{p}-noise" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="1.4" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 {T['noise']} 0"/><feComposite in2="SourceGraphic" operator="in"/></filter>
<filter id="{p}-bloom" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur stdDeviation="4"/></filter>
<filter id="{p}-soft" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="8"/></filter>
</defs>
<rect width="1008" height="340" fill="url(#{p}-sky)"/>
{sky_obj}
<rect y="96" width="1008" height="40" fill="url(#{p}-glow)"/>
<path d="{treeline(132, 16, 18, 1)}" fill="{T['tree_far']}"/>
<g>{city}</g>
<path d="{treeline(134, 9, 10, 2)}" fill="{T['tree_near']}"/>
<rect y="132" width="1008" height="208" fill="{T['ground']}"/>
<rect y="132" width="1008" height="208" fill="#fff" filter="url(#{p}-noise)"/>
<polygon points="470,132 482,132 -60,340 -400,340" fill="{T['far_road']}"/>
<g>{onc}</g>
<polygon points="486,132 522,132 1000,340 8,340" fill="url(#{p}-road)"/>
<polygon points="486,132 522,132 1000,340 8,340" fill="#fff" filter="url(#{p}-noise)"/>
<polygon points="486,132 489,132 64,340 44,340" fill="#f2f0ea" opacity="{T['paint']}"/>
<polygon points="519,132 522,132 964,340 944,340" fill="#f2f0ea" opacity="{T['paint']}"/>
<polygon points="430,214 578,214 524,134 484,134" fill="url(#{p}-beam)" filter="url(#{p}-bloom)"/>
<g>{lane}</g>
<g fill="#ff2a3a" opacity="{.8 if T['night'] else .35}"><circle cx="499" cy="134.5" r=".9"/><circle cx="503" cy="134.5" r=".9"/><circle cx="541" cy="136" r="1"/><circle cx="546" cy="136" r="1"/></g>
<g style="animation: ch-sway 6s ease-in-out infinite">
<g style="animation: dk-vib 1.1s ease-in-out infinite">
{sun_shadow}
<ellipse cx="504" cy="331" rx="132" ry="8" fill="#000" opacity="{T['shadow']}" filter="url(#{p}-bloom)"/>
<ellipse cx="504" cy="318" rx="150" ry="16" fill="#ff1a2a" opacity="{T['ground_glow']}" filter="url(#{p}-soft)"{tlc}/>
<rect x="414" y="282" width="58" height="46" rx="7" fill="{T['tire']}"/><rect x="536" y="282" width="58" height="46" rx="7" fill="{T['tire']}"/>
<g stroke="#2a2a2f" stroke-width="2"><line x1="420" y1="300" x2="466" y2="300"/><line x1="420" y1="312" x2="466" y2="312"/><line x1="542" y1="300" x2="588" y2="300"/><line x1="542" y1="312" x2="588" y2="312"/></g>
<rect x="408" y="296" width="44" height="32" rx="2" fill="{T['flap']}"/><rect x="556" y="296" width="44" height="32" rx="2" fill="{T['flap']}"/>
<rect x="404" y="104" width="200" height="182" rx="3" fill="url(#{p}-alu)"/>
{ribs}
<rect x="407.5" y="111" width="193" height="170" fill="none" stroke="{T['frame']}" stroke-width="5"/>
<rect x="404" y="104" width="200" height="8" fill="{T['top']}"/>
<line x1="504" y1="113" x2="504" y2="279" stroke="{T['seam']}" stroke-width="2"/>
<g fill="{T['hinge']}">{''.join(f'<rect x="404" y="{y}" width="9" height="12" rx="1.5"/><rect x="595" y="{y}" width="9" height="12" rx="1.5"/>' for y in (122, 168, 214, 258))}</g>
<g stroke="{T['rod']}" stroke-width="3" stroke-linecap="round">{''.join(f'<line x1="{x}" y1="152" x2="{x}" y2="276"/>' for x in (440, 474, 534, 568))}</g>
<g fill="{T['keeper']}">{''.join(f'<rect x="{x-4}" y="150" width="8" height="6" rx="1"/><rect x="{x-4}" y="274" width="8" height="6" rx="1"/>' for x in (440, 474, 534, 568))}</g>
<g fill="{T['rod']}">{''.join(f'<rect x="{x}" y="224" width="20" height="4" rx="2"/>' for x in (440, 474, 514, 548))}</g>
<rect x="416" y="126" width="74" height="20" rx="2" fill="#8a1730"/>
<text x="453" y="140" text-anchor="middle" font-family="Inter, sans-serif" font-weight="800" font-size="10" letter-spacing="1.5" fill="#fff">ROADHAND</text>
<rect x="520" y="126" width="62" height="20" rx="2" fill="#1c2538"/>
<text x="551" y="139.5" text-anchor="middle" font-family="JetBrains Mono, monospace" font-weight="700" font-size="9" fill="#bcd0ff">REEFER −10°F</text>
<g fill="#e8e6e1"><rect x="404" y="104" width="16" height="4"/><rect x="404" y="104" width="4" height="16"/><rect x="588" y="104" width="16" height="4"/><rect x="600" y="104" width="4" height="16"/></g>
<g fill="{tl_on}"><circle cx="410" cy="108" r="2"/><circle cx="598" cy="108" r="2"/><circle cx="494" cy="108" r="1.8"/><circle cx="504" cy="108" r="1.8"/><circle cx="514" cy="108" r="1.8"/></g>
<rect x="404" y="104" width="200" height="182" rx="3" fill="url(#{p}-sheen)"/>
{tape}
<rect x="404" y="286" width="200" height="12" fill="{T['sill']}"/>
<g{tlc} opacity="{T['tail_glow']*2:.2f}"><ellipse cx="432" cy="291" rx="26" ry="11" fill="#ff1a2a" opacity=".45" filter="url(#{p}-bloom)"/><ellipse cx="576" cy="291" rx="26" ry="11" fill="#ff1a2a" opacity=".45" filter="url(#{p}-bloom)"/></g>
{tl}
<circle cx="462" cy="291" r="2.6" fill="#f2f2ee" opacity=".7"/><circle cx="546" cy="291" r="2.6" fill="#f2f2ee" opacity=".7"/>
<rect x="490" y="287" width="28" height="10" rx="1" fill="#d8d5c8"/>
<rect x="420" y="300" width="168" height="6" fill="{T['icc']}"/>
{icc}
</g>
</g>
<rect width="1008" height="340" fill="url(#{p}-vig)"/>
</svg>'''


def scene_b(T):
    p = T['p']; rnd = random.Random(11); night = T['night']

    def truck_top(x, y, cab, hero=False):
        beam = f'<polygon points="{x+6},{y} {x+34},{y} {x+52},{y-90} {x-12},{y-90}" fill="url(#{p}b-beam)"/>' if night else ''
        bows = ''.join(f'<line x1="{x+2}" y1="{y+46+i*12}" x2="{x+38}" y2="{y+46+i*12}" stroke="#000" stroke-opacity=".08"/>' for i in range(10))
        sx = 0 if night else 6
        return (f'<g>{beam}'
                f'<rect x="{x+1+sx}" y="{y+2+sx/2}" width="40" height="190" rx="4" fill="#000" opacity="{.55 if night else .3}" filter="url(#{p}b-blur)"/>'
                f'<rect x="{x+2}" y="{y}" width="36" height="34" rx="7" fill="{cab}"/>'
                f'<rect x="{x+6}" y="{y+4}" width="28" height="9" rx="3" fill="#0d1420"/>'
                f'<rect x="{x+6}" y="{y+18}" width="28" height="12" rx="2" fill="#000" opacity=".18"/>'
                + (f'<circle cx="{x+6}" cy="{y+1}" r="2" fill="#fff8e0"/><circle cx="{x+34}" cy="{y+1}" r="2" fill="#fff8e0"/>' if night else '')
                + f'<rect x="{x}" y="{y+40}" width="40" height="146" rx="2" fill="#d4d7db"/>{bows}'
                + (f'<rect x="{x+8}" y="{y+96}" width="24" height="34" rx="2" fill="#8a1730" opacity=".9"/><text x="{x+20}" y="{y+117}" text-anchor="middle" font-family="Inter, sans-serif" font-weight="800" font-size="10" fill="#fff">RH</text>' if hero else '')
                + f'<rect x="{x+1}" y="{y+184}" width="6" height="3" fill="#ff2a3a"/><rect x="{x+33}" y="{y+184}" width="6" height="3" fill="#ff2a3a"/>'
                + (f'<ellipse cx="{x+20}" cy="{y+190}" rx="22" ry="7" fill="#ff1a2a" opacity=".22" filter="url(#{p}b-blur)"/>' if night else '') + '</g>')

    def car_top(x, y, col, oncoming=False):
        shadow = '' if night else f'<rect x="{x+4}" y="{y+3}" width="22" height="46" rx="6" fill="#000" opacity=".28" filter="url(#{p}b-blur)"/>'
        if oncoming:
            beam = f'<polygon points="{x+4},{y+46} {x+18},{y+46} {x+34},{y+120} {x-12},{y+120}" fill="url(#{p}b-beam2)"/>' if night else ''
            return (f'<g>{beam}{shadow}<rect x="{x}" y="{y}" width="22" height="46" rx="6" fill="{col}"/><rect x="{x+3}" y="{y+28}" width="16" height="8" rx="2" fill="#0d1420"/>'
                    f'<rect x="{x+3}" y="{y+10}" width="16" height="6" rx="2" fill="#0d1420"/>'
                    + (f'<circle cx="{x+4}" cy="{y+45}" r="1.8" fill="#fff"/><circle cx="{x+18}" cy="{y+45}" r="1.8" fill="#fff"/>' if night else '') + '</g>')
        beam = f'<polygon points="{x+4},{y} {x+18},{y} {x+34},{y-70} {x-12},{y-70}" fill="url(#{p}b-beam)"/>' if night else ''
        return (f'<g>{beam}{shadow}<rect x="{x}" y="{y}" width="22" height="46" rx="6" fill="{col}"/><rect x="{x+3}" y="{y+8}" width="16" height="8" rx="2" fill="#0d1420"/>'
                f'<rect x="{x+3}" y="{y+30}" width="16" height="6" rx="2" fill="#0d1420"/>'
                f'<rect x="{x+1}" y="{y+43}" width="5" height="3" fill="#ff2a3a"/><rect x="{x+16}" y="{y+43}" width="5" height="3" fill="#ff2a3a"/></g>')

    flow = ''
    for k in range(-2, 7):
        for lx in (419, 589):
            flow += f'<rect x="{lx}" y="{k*80}" width="3" height="26" fill="{T["b_line"]}" opacity=".85"/>'
    for k in range(-1, 4):
        y = k * 160 + 40
        for px, side in ((340, 1), (668, -1)):
            pool = f'<ellipse cx="{px + side*40}" cy="{y}" rx="70" ry="60" fill="url(#{p}b-pool)"/>' if night else f'<line x1="{px+side*4}" y1="{y+4}" x2="{px + side*32}" y2="{y+4}" stroke="#000" stroke-opacity=".25" stroke-width="3"/>'
            flow += (pool + f'<rect x="{px-3}" y="{y-3}" width="6" height="6" rx="1" fill="#3a3b40"/>'
                     f'<line x1="{px}" y1="{y}" x2="{px + side*28}" y2="{y}" stroke="#3a3b40" stroke-width="2"/>'
                     f'<circle cx="{px + side*28}" cy="{y}" r="3" fill="{"#ffd9a0" if night else "#b9bcc2"}"/>')
    trees = ''.join(f'<circle cx="{rnd.choice([rnd.uniform(0,300), rnd.uniform(710,1008)]):.0f}" cy="{rnd.uniform(-40,380):.0f}" r="{rnd.uniform(10,26):.0f}" fill="{T["b_tree"]}" opacity=".95"/>' for _ in range(40))
    return f'''<svg viewBox="0 0 1008 340" width="1008" height="340" preserveAspectRatio="xMidYMid slice" style="position: absolute; inset: 0; width: 100%; height: 100%">
<defs>
<linearGradient id="{p}b-beam" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#fff2cf" stop-opacity="{T['b_beam']}"/><stop offset="1" stop-color="#fff2cf" stop-opacity="0"/></linearGradient>
<linearGradient id="{p}b-beam2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff2cf" stop-opacity="{T['b_beam']*.9:.2f}"/><stop offset="1" stop-color="#fff2cf" stop-opacity="0"/></linearGradient>
<radialGradient id="{p}b-pool"><stop offset="0" stop-color="#ffc77a" stop-opacity="{T['b_pool']}"/><stop offset="1" stop-color="#ffc77a" stop-opacity="0"/></radialGradient>
<radialGradient id="{p}b-vig" cx=".5" cy=".5" r=".75"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="{T['vig']+.05:.2f}"/></radialGradient>
<filter id="{p}b-blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3"/></filter>
<filter id="{p}b-noise" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="1.3" numOctaves="2" seed="9"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .08 0"/><feComposite in2="SourceGraphic" operator="in"/></filter>
</defs>
<rect width="1008" height="340" fill="{T['b_ground']}"/>
<g style="animation: dk-flow 1.4s linear infinite">{trees}</g>
<rect width="1008" height="340" fill="#fff" filter="url(#{p}b-noise)"/>
<rect x="330" y="0" width="348" height="340" fill="{T['b_road']}"/>
<rect x="330" y="0" width="348" height="340" fill="#fff" filter="url(#{p}b-noise)"/>
<rect x="496" y="0" width="16" height="340" fill="{T['b_median']}"/>
<rect x="348" y="0" width="3" height="340" fill="{T['b_line']}" opacity=".9"/><rect x="657" y="0" width="3" height="340" fill="{T['b_line']}" opacity=".9"/>
<rect x="490" y="0" width="3" height="340" fill="#d8a31a"/><rect x="515" y="0" width="3" height="340" fill="#d8a31a"/>
<g style="animation: dk-flow 1.4s linear infinite">{flow}</g>
<g style="animation: ch-down 2.6s linear infinite">{car_top(372, -60, '#3b4252', True)}</g>
<g style="animation: ch-down 3.4s linear -1.6s infinite">{car_top(446, -60, '#9a9da3', True)}</g>
<g style="animation: dk-pass 11s linear infinite">{car_top(610, 0, '#2d4b7a')}</g>
<g style="animation: ch-sway 6s ease-in-out infinite">{truck_top(533, 104, '#8a1730', hero=True)}</g>
<rect width="1008" height="340" fill="url(#{p}b-vig)"/>
</svg>'''


def scene_c(T):
    p = T['p']; night = T['night']

    def door(x, n, state):
        w, top, bot = 120, 120, 262
        o = f'<rect x="{x-6}" y="{top-6}" width="{w+12}" height="{bot-top+6}" fill="{T["c_gap"]}"/>'
        if state == 'closed':
            o += f'<rect x="{x}" y="{top}" width="{w}" height="{bot-top}" fill="url(#{p}c-door)"/>'
            o += ''.join(f'<line x1="{x}" y1="{y}" x2="{x+w}" y2="{y}" stroke="#000" stroke-opacity=".22"/>' for y in range(top+12, bot, 12))
        else:
            o += f'<rect x="{x}" y="{top}" width="{w}" height="{bot-top}" fill="url(#{p}c-inside)"/>'
            o += f'<rect x="{x}" y="{top}" width="{w}" height="16" fill="url(#{p}c-door)"/>'
            o += f'<rect x="{x}" y="{bot-12}" width="{w}" height="12" fill="{"#3a3024" if night else "#2e271f"}"/>'
            for px, d in ((x+10, 0), (x+44, 1.5), (x+78, 3)):
                o += f'<g style="animation: ch-pop 6s ease-out {d}s infinite"><rect x="{px}" y="{bot-46}" width="30" height="32" fill="#a67c4e"/><line x1="{px}" y1="{bot-30}" x2="{px+30}" y2="{bot-30}" stroke="#7a5532"/><rect x="{px-1}" y="{bot-14}" width="32" height="4" fill="#5c4026"/></g>'
            fk = '#1a1208' if night else '#d9a400'
            o += (f'<g style="animation: dk-fork 8s ease-in-out infinite"><rect x="{x+6}" y="{bot-58}" width="26" height="30" rx="3" fill="{fk}"/>'
                  f'<rect x="{x+30}" y="{bot-70}" width="3" height="56" fill="#1a1208"/><rect x="{x+33}" y="{bot-18}" width="18" height="3" fill="#1a1208"/>'
                  f'<circle cx="{x+12}" cy="{bot-16}" r="6" fill="#1a1208"/><circle cx="{x+28}" cy="{bot-16}" r="6" fill="#1a1208"/></g>')
        o += f'<rect x="{x+14}" y="{bot-2}" width="14" height="18" rx="2" fill="{T["c_bumper"]}"/><rect x="{x+w-28}" y="{bot-2}" width="14" height="18" rx="2" fill="{T["c_bumper"]}"/>'
        o += f'<text x="{x+w-8}" y="108" text-anchor="end" font-family="Inter, sans-serif" font-weight="800" font-size="13" fill="{T["c_num"]}" opacity=".85">{n}</text>'
        o += f'<rect x="{x+w/2-9}" y="{top-40}" width="18" height="9" rx="2" fill="#2a2b30"/><rect x="{x+w/2-7}" y="{top-32}" width="14" height="3" fill="{T["c_lamp"]}"/>'
        if night:
            flick = ' style="animation: dk-flick 7s steps(1) infinite"' if n == 2 else ''
            o += f'<polygon points="{x+w/2-7},{top-30} {x+w/2+7},{top-30} {x+w+40},340 {x-40},340" fill="url(#{p}c-cone)"{flick}/>'
            o += f'<ellipse cx="{x+w/2}" cy="318" rx="46" ry="8" fill="#ffcf80" opacity=".18" filter="url(#{p}c-blur)"{flick}/>'
        else:
            o += f'<polygon points="{x-6},{top-6} {x+w+6},{top-6} {x+w+6},{top+8} {x-6},{top+8}" fill="#000" opacity=".12"/>'
        return o

    stripes = ''.join(f'<polygon points="{x-2},286 {x+2},286 {x+(x-504)*0.7+3},340 {x+(x-504)*0.7-3},340" fill="#d9b227" opacity="{.5 if night else .8}"/>' for x in (190, 330, 470, 610, 750, 890))
    sky = (f'<rect width="1008" height="60" fill="{T["c_sky"]}"/>' if night else
           f'<rect width="1008" height="60" fill="url(#{p}c-sky)"/><g filter="url(#{p}c-blur)" fill="#fff" opacity=".8" style="animation: dk-cloud 120s linear infinite"><ellipse cx="200" cy="24" rx="110" ry="10"/><ellipse cx="700" cy="18" rx="140" ry="9"/></g>')
    reflect = f'<g opacity=".35" filter="url(#{p}c-blur)"><rect x="575" y="292" width="30" height="40" fill="#f4cf8a"/></g>' if night else ''
    return f'''<svg viewBox="0 0 1008 340" width="1008" height="340" preserveAspectRatio="xMidYMid slice" style="position: absolute; inset: 0; width: 100%; height: 100%">
<defs>
<linearGradient id="{p}c-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6fa3d8"/><stop offset="1" stop-color="#bcd5ea"/></linearGradient>
<linearGradient id="{p}c-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{T['c_wall'][0]}"/><stop offset="1" stop-color="{T['c_wall'][1]}"/></linearGradient>
<linearGradient id="{p}c-door" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{T['c_door'][0]}"/><stop offset="1" stop-color="{T['c_door'][1]}"/></linearGradient>
<linearGradient id="{p}c-inside" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{T['c_inside'][0]}"/><stop offset="1" stop-color="{T['c_inside'][1]}"/></linearGradient>
<linearGradient id="{p}c-cone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd28a" stop-opacity="{T['c_cone']}"/><stop offset="1" stop-color="#ffd28a" stop-opacity="0"/></linearGradient>
<linearGradient id="{p}c-lot" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{T['c_lot'][0]}"/><stop offset="1" stop-color="{T['c_lot'][1]}"/></linearGradient>
<radialGradient id="{p}c-vig" cx=".5" cy=".5" r=".75"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="{T['vig']+.05:.2f}"/></radialGradient>
<filter id="{p}c-blur" x="-50%" y="-200%" width="200%" height="500%"><feGaussianBlur stdDeviation="5"/></filter>
<filter id="{p}c-noise" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="1.2" numOctaves="2" seed="5"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .08 0"/><feComposite in2="SourceGraphic" operator="in"/></filter>
</defs>
<rect width="1008" height="340" fill="{T['c_sky']}"/>
{sky}
<rect y="54" width="1008" height="232" fill="url(#{p}c-wall)"/>
<rect y="54" width="1008" height="232" fill="#fff" filter="url(#{p}c-noise)"/>
<g stroke="#000" stroke-opacity=".18">{''.join(f'<line x1="{x}" y1="54" x2="{x}" y2="286"/>' for x in range(56, 1008, 112))}</g>
<rect y="50" width="1008" height="8" fill="{T['c_band']}"/>
<rect y="262" width="1008" height="24" fill="{T['c_gap']}"/>
{door(110, 1, 'closed')}{door(320, 2, 'closed')}{door(530, 3, 'open')}{door(740, 4, 'closed')}
<rect y="286" width="1008" height="54" fill="url(#{p}c-lot)"/>
<rect y="286" width="1008" height="54" fill="#fff" filter="url(#{p}c-noise)"/>
{stripes}
{reflect}
<rect width="1008" height="340" fill="url(#{p}c-vig)"/>
</svg>'''


def build(theme):
    T = NIGHT if theme == 'dark' else DAY
    return scene_a(T), scene_b(T), scene_c(T)


KEYFRAMES = ('@keyframes dk-tw{0%,100%{opacity:.25}50%{opacity:.9}}'
             '@keyframes dk-cloud{from{transform:translateX(-200px)}to{transform:translateX(300px)}}'
             '@keyframes dk-vib{0%,100%{transform:translateY(0)}50%{transform:translateY(.6px)}}'
             '@keyframes dk-brake{0%,78%,96%,100%{opacity:.75}82%,92%{opacity:1}}'
             '@keyframes dk-flow{from{transform:translateY(0)}to{transform:translateY(160px)}}'
             '@keyframes dk-pass{from{transform:translateY(380px)}to{transform:translateY(-120px)}}'
             '@keyframes dk-fork{0%,100%{transform:translateX(0)}45%,55%{transform:translateX(56px)}}'
             '@keyframes dk-flick{0%,100%{opacity:1}62%{opacity:.35}63%{opacity:1}65%{opacity:.5}66%{opacity:1}}'
             '.dk-tl{animation:dk-brake 9s ease-in-out infinite}')
