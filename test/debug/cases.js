// Each file is a virtual ES module with one named export. The entry point is
// both the code shown to the reviewer and the function used for integration tests.
const file = (name, args, before, after = before) => ({
  name,
  args: args.split(' '),
  before,
  after,
});
const grid = (...axes) =>
  axes.reduce((rows, axis) => rows.flatMap(row => axis.map(x => [...row, x])), [[]]);

export const tickets = [
  {
    id: 'checkout',
    issue:
      'Coupon checkout totals drift. discount returns cents off, floored after applying the percentage to the entire subtotal. tax returns cents of sales tax on the discounted balance, rounded to nearest cent with half cents up. subtotal returns cents before discounts.',
    files: [
      file('subtotal', 'price qty', 'price * qty'),
      file(
        'discount',
        'cents pct',
        'Math.round(cents * pct / 100)',
        'Math.floor(cents * pct / 100)'
      ),
      file('tax', 'net rate', 'Math.floor(net * rate / 100)', 'Math.round(net * rate / 100)'),
    ],
    main({ subtotal, discount, tax }, price, qty, pct, rate) {
      const gross = subtotal(price, qty);
      const net = gross - discount(gross, pct);
      return net + tax(net, rate);
    },
    visible: [
      [199, 3, 15, 8],
      [10, 1, 0, 5],
      [100, 2, 50, 0],
    ],
    domain: grid(
      [0, 1, 5, 10, 19, 99, 100, 199, 349],
      [1, 2, 3, 7],
      [0, 5, 15, 50, 100],
      [0, 5, 8, 10]
    ),
  },
  {
    id: 'notifications',
    issue:
      'Delayed notifications arrive too early or after expiry. due adds the delay in seconds to a creation timestamp in milliseconds. live includes creation but excludes expiry. ready includes the exact due time. All timestamps are milliseconds.',
    files: [
      file('due', 'created seconds', 'created + seconds', 'created + seconds * 1000'),
      file(
        'live',
        'now created expires',
        'now >= created && now <= expires',
        'now >= created && now < expires'
      ),
      file('ready', 'now deadline', 'now >= deadline'),
    ],
    main({ due, live, ready }, now, created, seconds, expires) {
      return live(now, created, expires) && ready(now, due(created, seconds));
    },
    visible: [
      [1002, 1000, 2, 5000],
      [3000, 1000, 2, 5000],
      [5000, 1000, 0, 5000],
    ],
    domain: grid(
      [0, 999, 1000, 1002, 1999, 2000, 3000, 5000, 8000],
      [0, 1000],
      [0, 1, 2, 5],
      [1000, 3000, 5000, 8000]
    ),
  },
  {
    id: 'inventory',
    issue:
      'The warehouse oversells reserved stock. available subtracts active holds and clamps at zero. packs counts only full cartons. fulfill requires a strictly positive request of at most the available carton count.',
    files: [
      file('available', 'stock holds', 'stock - holds', 'Math.max(0, stock - holds)'),
      file('packs', 'free size', 'Math.ceil(free / size)', 'Math.floor(free / size)'),
      file(
        'fulfill',
        'count requested',
        'requested <= count',
        'requested > 0 && requested <= count'
      ),
    ],
    main({ available, packs, fulfill }, stock, holds, size, requested) {
      return fulfill(packs(available(stock, holds), size), requested);
    },
    visible: [
      [10, 3, 4, 2],
      [0, 2, 3, 0],
      [8, 0, 4, 2],
    ],
    domain: grid([0, 1, 3, 8, 10, 40], [0, 1, 2, 3, 10], [1, 2, 3, 4, 7], [0, 1, 2, 3, 5]),
  },
  {
    id: 'uploads',
    issue:
      'Resumed uploads skip data. offset is the zero-based byte position of a one-based part number. remaining counts bytes from that position to EOF, never negative. payload is capped by the part size.',
    files: [
      file('offset', 'part size', 'part * size', '(part - 1) * size'),
      file(
        'remaining',
        'total start',
        'Math.max(0, total - start + 1)',
        'Math.max(0, total - start)'
      ),
      file('payload', 'left size', 'Math.min(left, size)'),
    ],
    main({ offset, remaining, payload }, total, size, part) {
      return payload(remaining(total, offset(part, size)), size);
    },
    visible: [
      [10, 4, 3],
      [8, 4, 2],
      [0, 1, 1],
    ],
    domain: grid([0, 1, 3, 4, 7, 8, 9, 10, 16, 31], [1, 2, 3, 4, 8], [1, 2, 3, 4, 5, 9]),
  },
  {
    id: 'metering',
    issue:
      'Usage invoices are high. excess deducts included bytes with a floor of zero. blocks charges one unit per started KiB of excess (1024 bytes), zero for none. charge caps the bill in cents at the plan limit.',
    files: [
      file('excess', 'bytes included', 'Math.max(0, bytes - included)'),
      file('blocks', 'bytes', 'Math.ceil(bytes / 1000)', 'Math.ceil(bytes / 1024)'),
      file(
        'charge',
        'units price limit',
        'Math.min(units, limit) * price',
        'Math.min(units * price, limit)'
      ),
    ],
    main({ excess, blocks, charge }, bytes, included, price, limit) {
      return charge(blocks(excess(bytes, included)), price, limit);
    },
    visible: [
      [1024, 0, 5, 20],
      [4096, 1024, 5, 8],
      [100, 100, 2, 5],
    ],
    domain: grid(
      [0, 100, 999, 1000, 1023, 1024, 1025, 2048, 4096],
      [0, 100, 1024],
      [0, 2, 5, 15],
      [0, 5, 8, 20]
    ),
  },
  {
    id: 'transit',
    issue:
      'Fare estimates fail for overnight journeys. elapsed returns forward minutes between two minutes of day, zero for equal times. zones returns the number of zone borders crossed in either direction. fare charges 200 cents plus 50 per border plus 100 for journeys strictly longer than 90 minutes.',
    files: [
      file('elapsed', 'start end', 'Math.abs(end - start)', '(end - start + 1440) % 1440'),
      file('zones', 'from to', 'Math.abs(to - from)'),
      file(
        'fare',
        'minutes borders',
        '200 + 50 * borders + (minutes >= 90 ? 100 : 0)',
        '200 + 50 * borders + (minutes > 90 ? 100 : 0)'
      ),
    ],
    main({ elapsed, zones, fare }, start, end, from, to) {
      return fare(elapsed(start, end), zones(from, to));
    },
    visible: [
      [1430, 10, 1, 2],
      [60, 150, 3, 1],
      [0, 180, 1, 1],
    ],
    domain: grid([0, 60, 720, 1350, 1430], [0, 10, 90, 150, 180, 720, 1439], [1, 2, 3], [1, 2, 3]),
  },
  {
    id: 'reservations',
    issue:
      'Rooms are offered during cleanup. release adds cleanup minutes after checkout. conflicts checks strictly positive overlap between two half-open time ranges, including cleanup where supplied. A zero-length request never conflicts. vacant means neither a booking conflict nor a maintenance closure.',
    files: [
      file('release', 'checkout cleanup', 'Math.max(checkout, cleanup)', 'checkout + cleanup'),
      file(
        'conflicts',
        'start end arrival free',
        'start <= free && arrival <= end',
        'Math.max(start, arrival) < Math.min(end, free)'
      ),
      file('vacant', 'busy closed', '!busy && !closed'),
    ],
    main({ release, conflicts, vacant }, start, end, arrival, checkout, cleanup, closed) {
      return vacant(conflicts(start, end, arrival, release(checkout, cleanup)), closed);
    },
    visible: [
      [13, 16, 8, 12, 3, 0],
      [12, 14, 8, 12, 0, 0],
      [9, 9, 8, 12, 0, 0],
    ],
    domain: grid(
      [7, 8, 9, 12, 13, 15],
      [8, 9, 12, 14, 16],
      [8, 9],
      [10, 12],
      [0, 1, 3],
      [0, 1]
    ).filter(([a, b]) => a <= b),
  },
  {
    id: 'rollout',
    issue:
      'Some accounts see disabled features. bucket maps signed integer IDs into 0 through 99 by wrapping modulo 100. selected includes exactly the first pct buckets starting at zero. enabled requires membership in the selected cohort and no opt-out, even for staff.',
    files: [
      file('bucket', 'id', 'Math.abs(id % 100)', '((id % 100) + 100) % 100'),
      file('selected', 'slot pct', 'slot <= pct', 'slot < pct'),
      file(
        'enabled',
        'member optedOut staff',
        '(member || staff) && !optedOut',
        'member && !optedOut'
      ),
    ],
    main({ bucket, selected, enabled }, id, pct, optedOut, staff) {
      return enabled(selected(bucket(id), pct), optedOut, staff);
    },
    visible: [
      [-1, 10, 0, 0],
      [25, 25, 0, 0],
      [99, 1, 0, 1],
      [4, 10, 0, 0],
    ],
    domain: grid(
      [-309, -200, -99, -1, 0, 1, 4, 25, 50, 99, 100, 101],
      [0, 1, 10, 25, 50, 100],
      [0, 1],
      [0, 1]
    ),
  },
  {
    id: 'payroll',
    issue:
      'Shift pay ignores unpaid time. worked subtracts the unpaid break from elapsed minutes, flooring at zero. extra counts only minutes beyond eight paid hours. wages pays base for all worked minutes plus half base for extra minutes. Round the final cents once, nearest with halves up.',
    files: [
      file('worked', 'minutes pause', 'Math.max(0, minutes - pause)'),
      file('extra', 'paid', 'Math.max(0, paid - 8)', 'Math.max(0, paid - 480)'),
      file(
        'wages',
        'paid overtime cents',
        'paid * cents + Math.floor(overtime * cents / 2)',
        'Math.round(paid * cents + overtime * cents / 2)'
      ),
    ],
    main({ worked, extra, wages }, minutes, pause, cents) {
      const paid = worked(minutes, pause);
      return wages(paid, extra(paid), cents);
    },
    visible: [
      [510, 30, 3],
      [511, 30, 3],
      [100, 120, 1],
    ],
    domain: grid([0, 1, 100, 479, 480, 481, 510, 511, 600], [0, 1, 15, 30, 120], [1, 2, 3, 7, 12]),
  },
  {
    id: 'images',
    issue:
      'Image previews stretch small photos. scale is the largest uniform factor that fits both bounds without upscaling. pixels floors the scaled length and guarantees at least one pixel. area multiplies the output dimensions. All source and box dimensions are positive.',
    files: [
      file(
        'scale',
        'w h maxW maxH',
        'Math.max(maxW / w, maxH / h)',
        'Math.min(1, maxW / w, maxH / h)'
      ),
      file(
        'pixels',
        'length factor',
        'Math.round(length * factor)',
        'Math.max(1, Math.floor(length * factor))'
      ),
      file('area', 'width height', 'width * height'),
    ],
    main({ scale, pixels, area }, w, h, maxW, maxH) {
      const factor = scale(w, h, maxW, maxH);
      return area(pixels(w, factor), pixels(h, factor));
    },
    visible: [
      [6, 4, 4, 4],
      [1, 20, 4, 4],
      [2, 2, 8, 8],
    ],
    domain: grid([1, 2, 3, 6, 12], [1, 2, 4, 7, 20], [1, 3, 4, 8], [1, 2, 4, 8]),
  },
];
