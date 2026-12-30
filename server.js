// PULSE HEALTH CARE - complete backend in one file
require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');

const { MONGODB_URI, JWT_SECRET, PORT = 5000, NODE_ENV, CLIENT_URL = 'http://localhost:5173' } = process.env;
if (!MONGODB_URI || !JWT_SECRET) { console.error('Set MONGODB_URI and JWT_SECRET in server/.env'); process.exit(1); }
const PROD = NODE_ENV === 'production';

/* ===================== HELPERS ===================== */
const { Schema, model } = mongoose;
const ref = (name, extra = {}) => ({ type: Schema.Types.ObjectId, ref: name, ...extra });
const str = (extra = {}) => ({ type: String, trim: true, maxlength: 2000, ...extra });
const req_ = { required: true };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const nowTime = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
const addDays = (n) => { const d = new Date(today() + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));
const isDate = { type: String, match: [/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'] };
const mobileField = { type: String, required: true, match: [/^[0-9]{10}$/, 'Mobile must be 10 digits'] };
const image = { type: String, maxlength: 1500000, match: [/^(data:image\/(png|jpeg|webp);base64,|https:\/\/|$)/, 'Only PNG, JPG or WEBP images'] };

/* ===================== MODELS ===================== */
const ROLES = ['SUPER_ADMIN', 'RECEPTIONIST', 'DOCTOR', 'LAB_STAFF', 'PHARMACY_STAFF', 'DAYCARE_STAFF', 'MARKETING_STAFF', 'ACCOUNTS_STAFF', 'PATIENT'];
const APT_STATUS = ['Pending', 'Confirmed', 'Rescheduled', 'Cancelled', 'Patient Arrived', 'Completed', 'No Show'];
const ENQ_STATUS = ['New', 'In Progress', 'Contacted', 'Confirmed', 'Completed', 'Closed'];
const CALL_STATUS = ['New', 'Assigned', 'Callback Pending', 'Contacted', 'Consultation Scheduled', 'Follow-up Required', 'Completed', 'Closed'];
const FU_STATUS = ['Pending', 'Contacted', 'No Response', 'Scheduled', 'Completed', 'Cancelled'];
const EM_STATUS = ['New', 'Acknowledged', 'Assigned', 'Contacted', 'Referred', 'Follow-up Required', 'Resolved', 'Closed'];
const REF_STATUS = ['Registered', 'Pending Verification', 'Eligible', 'Reward Credited', 'Rejected'];
const history = [{ _id: false, at: { type: Date, default: Date.now }, by: String, action: String }];
const make = (name, fields, indexes = []) => {
  const schema = new Schema(fields, { timestamps: true });
  indexes.forEach(([keys, options]) => schema.index(keys, options));
  return model(name, schema);
};

const User = make('User', {
  name: str(req_), email: str({ required: true, unique: true, lowercase: true }), password: { type: String, required: true, select: false },
  role: { type: String, enum: ROLES, required: true }, doctor: ref('Doctor'), patient: ref('Patient'), active: { type: Boolean, default: true },
});
const Patient = make('Patient', {
  patientId: str({ unique: true }), name: str(req_), mobile: mobileField, email: str({ lowercase: true }), age: { type: Number, min: 0, max: 120 },
  gender: str({ enum: ['Male', 'Female', 'Other', ''] }), address: str(), referralCode: str({ unique: true }),
}, [[{ mobile: 1 }]]);
const Speciality = make('Speciality', {
  name: str({ required: true, unique: true }), icon: str(), image, description: str(), consultationInfo: str(), active: { type: Boolean, default: true },
});
const Doctor = make('Doctor', {
  name: str(req_), qualifications: str(), specialization: str(), photo: image, fee: { type: Number, min: 0, default: 0 },
  type: { type: String, enum: ['Permanent', 'Visiting'], default: 'Permanent' }, availability: str(),
  workingDays: { type: [{ type: Number, min: 0, max: 6 }], default: [1, 2, 3, 4, 5, 6] },
  slots: { type: [String], default: ['09:30', '10:00', '10:30', '11:00', '11:30', '17:00', '17:30', '18:00'] },
  specialities: [ref('Speciality')], active: { type: Boolean, default: true },
});
const Service = make('Service', {
  name: str(req_), category: { type: String, enum: ['OP Consultation', 'Laboratory', 'Pharmacy', 'Day Care'], required: true },
  description: str(), price: { type: Number, min: 0 }, discountPct: { type: Number, min: 0, max: 100, default: 0 },
  isModule: { type: Boolean, default: false }, active: { type: Boolean, default: true },
});
const Appointment = make('Appointment', {
  reference: str({ unique: true }), patient: ref('Patient', req_), name: str(req_), mobile: mobileField, email: str(), age: { type: Number, min: 0, max: 120 }, gender: str(),
  doctor: ref('Doctor', req_), speciality: ref('Speciality'), date: { ...isDate, required: true }, time: str(req_), reason: str(req_),
  status: { type: String, enum: APT_STATUS, default: 'Pending' }, slotTaken: { type: Boolean, default: true }, doctorNotes: str(), history,
}, [[{ doctor: 1, date: 1, time: 1 }, { unique: true, partialFilterExpression: { slotTaken: true } }]]);
const Enquiry = make('Enquiry', {
  reference: str({ unique: true }), type: { type: String, enum: ['Laboratory', 'Pharmacy', 'Day Care', 'Speciality', 'General'], required: true },
  patient: ref('Patient'), name: str(req_), mobile: mobileField, subject: str(), message: str(req_), speciality: ref('Speciality'), service: ref('Service'),
  preferredDate: str(), prescription: { type: String, select: false, maxlength: 2000000 }, hasPrescription: Boolean, doctor: ref('Doctor'),
  status: { type: String, enum: ENQ_STATUS, default: 'New' }, notes: str(), history,
});
const ConsultationRequest = make('ConsultationRequest', {
  reference: str({ unique: true }), patient: ref('Patient'), name: str(req_), mobile: mobileField,
  type: { type: String, enum: ['Phone', 'WhatsApp', 'In-person'], required: true }, preferredDate: str(), preferredTime: str(), reason: str(req_),
  staff: ref('User'), doctor: ref('Doctor'), status: { type: String, enum: CALL_STATUS, default: 'New' }, notes: str(), history,
});
const FollowUp = make('FollowUp', {
  patient: ref('Patient'), name: str(req_), mobile: mobileField, requestType: str(req_), staff: ref('User'), doctor: ref('Doctor'),
  previousContact: str(), nextDate: { ...isDate, required: true }, reason: str(req_), notes: str(),
  status: { type: String, enum: FU_STATUS, default: 'Pending' }, history,
}, [[{ nextDate: 1, status: 1 }]]);
const EmergencyRequest = make('EmergencyRequest', {
  reference: str({ unique: true }), patient: ref('Patient'), name: str(req_), mobile: mobileField, concern: str(req_), description: str(req_),
  location: str(), preferredTime: str(), priority: { type: String, default: 'URGENT' }, doctor: ref('Doctor'), referredTo: str(),
  status: { type: String, enum: EM_STATUS, default: 'New' }, notes: str(), history,
});
const LoyaltyAccount = make('LoyaltyAccount', {
  patient: ref('Patient', { required: true, unique: true }), available: { type: Number, default: 0, min: 0 }, earned: { type: Number, default: 0 }, redeemed: { type: Number, default: 0 },
});
const LoyaltyTransaction = make('LoyaltyTransaction', {
  patient: ref('Patient', req_), type: { type: String, enum: ['Earn', 'Referral', 'Bonus', 'Redeem', 'Reversal', 'Expiry'], required: true },
  points: { type: Number, required: true }, note: str(), by: str(), key: { type: String, unique: true, sparse: true },
});
const Referral = make('Referral', {
  referrer: ref('Patient', req_), referred: ref('Patient', { required: true, unique: true }), code: str(), status: { type: String, enum: REF_STATUS, default: 'Registered' }, history,
});
const Offer = make('Offer', {
  title: str(req_), service: str(req_), percentage: { type: Number, required: true, min: 0, max: 100 }, startDate: { ...isDate, required: true },
  endDate: { ...isDate, required: true }, description: str(), active: { type: Boolean, default: true },
});
const HealthCamp = make('HealthCamp', {
  name: str(req_), date: { ...isDate, required: true }, timing: str(), location: str(req_), description: str(), facilities: str(), image,
  published: { type: Boolean, default: true }, completed: { type: Boolean, default: false },
});
const CampRegistration = make('CampRegistration', {
  camp: ref('HealthCamp', req_), name: str(req_), mobile: mobileField, age: { type: Number, required: true, min: 0, max: 120 }, attended: { type: Boolean, default: false },
}, [[{ camp: 1, mobile: 1, name: 1 }, { unique: true }]]);
const Notification = make('Notification', { event: str(), to: str(), subject: str(), body: str(), status: str() });
const AuditLog = make('AuditLog', { user: str(), role: str(), action: str(), target: str() });
const PaymentRecord = make('PaymentRecord', {
  patient: ref('Patient', req_), amount: { type: Number, required: true, min: 0 }, service: str(req_), reference: str(),
  status: { type: String, enum: ['Pending', 'Verified', 'Rejected'], default: 'Pending' },
});
const Setting = make('Setting', {
  key: str({ unique: true }), hospitalPhone: str(), whatsapp: str(), address: str(), about: str(),
  visitPoints: { type: Number, min: 0, default: 50 }, servicePoints: { type: Number, min: 0, default: 30 }, referralPoints: { type: Number, min: 0, default: 100 },
  ownerName: str({ default: 'Dr. Varun' }), ownerTitle: str({ default: 'Founder & Owner' }), ownerPhoto: image,
  ownerMessage: str({ default: 'Every patient deserves to be heard, respected and cared for. That is the promise we work by.' }),
  minRedeem: { type: Number, min: 1, default: 100 }, expiryDays: { type: Number, min: 0, default: 365 },
});
const Advertisement = make('Advertisement', {
  title: str(req_), subtitle: str(), badge: str(), ctaText: str(), ctaLink: str({ match: [/^(\/[^/\\].*|\/$|)$/, 'Button link must be a page path such as /offers'] }),
  theme: { type: String, enum: ['violet', 'ocean', 'emerald', 'sunset', 'royal'], default: 'violet' }, image,
  startDate: { ...isDate, required: true }, endDate: { ...isDate, required: true }, active: { type: Boolean, default: true },
});
const Counter = model('Counter', new Schema({ _id: String, n: Number }));

/* ===================== BUSINESS LOGIC ===================== */
const nextId = async (prefix) => prefix + (await Counter.findByIdAndUpdate(prefix, { $inc: { n: 1 } }, { upsert: true, returnDocument: 'after' })).n.toString().padStart(4, '0');
const settings = async () => Setting.findOneAndUpdate({ key: 'main' }, {}, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
const audit = (req, action, target) => AuditLog.create({ user: req.user?.email || 'public', role: req.user?.role || 'PUBLIC', action, target: String(target) }).catch(console.error);
const log = (doc, req, action) => doc.history.push({ by: req.user?.name || 'Website', action });

const mailer = process.env.SMTP_HOST && process.env.DEMO_MODE === 'false'
  ? nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure: process.env.SMTP_PORT === '465', auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } })
  : null;
async function notify(event, to, subject, body) {
  const recipients = to.filter(Boolean).join(', ');
  let status = 'DEMO / NOT SENT';
  if (mailer && recipients) {
    try { await mailer.sendMail({ from: process.env.SMTP_USER, to: recipients, subject, text: body }); status = 'SENT'; }
    catch (e) { status = 'FAILED'; console.error('Mail error:', e.message); }
  }
  await Notification.create({ event, to: recipients || '(not configured)', subject, body, status });
}
const admin = () => process.env.ADMIN_EMAIL;

async function createPatient(data) {
  const patientId = await nextId('PHC');
  const patient = await Patient.create({ ...data, patientId, referralCode: 'PULSE' + patientId.slice(3) });
  await LoyaltyAccount.create({ patient: patient._id });
  return patient;
}
// Logged-in patients keep their own record. Website visitors are matched only to records without a login.
async function patientFor(req, { name, mobile, email, age, gender }) {
  if (req.user?.role === 'PATIENT') return Patient.findById(req.user.patient);
  if (!/^[0-9]{10}$/.test(mobile || '')) fail(400, 'Mobile must be 10 digits');
  const owned = await User.find({ role: 'PATIENT' }).distinct('patient');
  return (await Patient.findOne({ mobile: String(mobile), name: String(name), _id: { $nin: owned } })) || createPatient({ name, mobile, email, age: age || undefined, gender });
}
async function addPoints(patient, type, points, note, key, by) {
  const tx = await LoyaltyTransaction.create({ patient, type, points, note, key, by }); // unique key stops duplicate rewards
  await LoyaltyAccount.updateOne({ patient }, { $inc: { available: points, earned: points } }, { upsert: true });
  return tx;
}
async function expirePoints(patient) {
  const { expiryDays } = await settings();
  if (!expiryDays) return;
  const txs = await LoyaltyTransaction.find({ patient });
  const cutoff = Date.now() - expiryDays * 864e5;
  const oldEarned = txs.filter((t) => t.points > 0 && t.createdAt < cutoff).reduce((s, t) => s + t.points, 0);
  const used = -txs.filter((t) => t.points < 0).reduce((s, t) => s + t.points, 0);
  const points = oldEarned - used;
  if (points <= 0) return;
  const done = await LoyaltyAccount.findOneAndUpdate({ patient, available: { $gte: points } }, { $inc: { available: -points } });
  if (done) await LoyaltyTransaction.create({ patient, type: 'Expiry', points: -points, note: 'Points expired', by: 'System' });
}
const serviceCompleted = async (patient) => Referral.updateOne({ referred: patient, status: 'Registered' }, { status: 'Pending Verification', $push: { history: { by: 'System', action: 'Eligible service completed' } } });

/* ===================== APP & MIDDLEWARE ===================== */
const app = express();
if (PROD) app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({ origin: CLIENT_URL.split(',') }));
app.use(express.json({ limit: '3mb' }));
app.use((req, res, next) => { // block MongoDB operator injection
  const bad = (v) => v && typeof v === 'object' && Object.entries(v).some(([k, x]) => k.startsWith('$') || k.includes('.') || bad(x));
  if (bad(req.body)) return res.status(400).json({ message: 'Invalid characters in request' });
  req.body = req.body || {};
  next();
});
const limiter = (max) => rateLimit({ windowMs: 15 * 60 * 1000, limit: max, message: { message: 'Too many requests. Please try again later.' } });
const publicLimit = limiter(Number(process.env.FORM_LIMIT || 60));

// optional=true lets public visitors through while still recognising a logged-in user
const auth = (optional) => async (req, res, next) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return optional ? next() : res.status(401).json({ message: 'Please log in' });
  try {
    const user = await User.findById(jwt.verify(token, JWT_SECRET).id);
    if (!user?.active) throw new Error();
    req.user = user; next();
  } catch { res.status(401).json({ message: 'Session expired. Please log in again.' }); }
};
const allow = (...roles) => [auth(), (req, res, next) => (req.user.role === 'SUPER_ADMIN' || roles.includes(req.user.role) ? next() : res.status(403).json({ message: 'You do not have permission for this' }))];
const DESK = ['RECEPTIONIST'];
const STAFF = ROLES.filter((r) => r !== 'PATIENT');

/* ===================== AUTH ===================== */
const session = async (user) => ({ token: jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '8h' }), user: await User.findById(user._id).populate('patient doctor') });

app.post('/api/auth/login', limiter(40), async (req, res) => {
  const email = String(req.body.email || '').toLowerCase();
  if (PROD && email.endsWith('.demo') && process.env.ALLOW_DEMO_LOGINS !== 'true') fail(403, 'Demo accounts are disabled in production');
  const user = await User.findOne({ email }).select('+password');
  if (!user?.active || !(await bcrypt.compare(String(req.body.password || ''), user.password))) fail(401, 'Wrong email or password');
  res.json(await session(user));
});
app.post('/api/auth/register', limiter(30), async (req, res) => {
  const { name, mobile, password, referralCode } = req.body;
  const email = String(req.body.email || '').toLowerCase().trim();
  if (!name || !/^\S+@\S+\.\S+$/.test(email) || !/^[0-9]{10}$/.test(mobile || '') || String(password || '').length < 6) fail(400, 'Enter name, valid email, 10 digit mobile and a password of 6+ characters');
  if (await User.exists({ email })) fail(409, 'This email is already registered');
  const owned = await User.find({ role: 'PATIENT' }).distinct('patient');
  if (await Patient.exists({ _id: { $in: owned }, mobile })) fail(409, 'This mobile number is already registered');
  let referrer;
  if (referralCode) {
    referrer = await Patient.findOne({ referralCode: String(referralCode).toUpperCase().trim() });
    if (!referrer) fail(400, 'Referral code not found');
    if (referrer.mobile === mobile || referrer.email === email) fail(400, 'You cannot refer yourself');
  }
  // A new record is always created: mobile numbers are not verified, so old records are never linked automatically.
  const patient = await createPatient({ name, mobile, email, age: req.body.age || undefined, gender: req.body.gender });
  const user = await User.create({ name, email, password: await bcrypt.hash(password, 10), role: 'PATIENT', patient: patient._id });
  if (referrer) await Referral.create({ referrer: referrer._id, referred: patient._id, code: referrer.referralCode, history: [{ by: name, action: 'Registered with code' }] });
  res.status(201).json(await session(user));
});
app.get('/api/auth/me', auth(), async (req, res) => res.json(await User.findById(req.user._id).populate('patient doctor')));

/* ===================== PATIENTS ===================== */
app.get('/api/patients', allow(...DESK, 'ACCOUNTS_STAFF'), async (req, res) => {
  const patients = await Patient.find().sort('-createdAt').limit(500).lean();
  const accounts = await LoyaltyAccount.find().lean();
  res.json(patients.map((p) => ({ ...p, loyalty: accounts.find((a) => String(a.patient) === String(p._id)) })));
});
const ownOrDesk = (req) => { if (req.user.role === 'PATIENT' ? String(req.user.patient) !== req.params.id : !['SUPER_ADMIN', 'RECEPTIONIST', 'ACCOUNTS_STAFF'].includes(req.user.role)) fail(403, 'Not allowed'); };
app.get('/api/patients/:id', auth(), async (req, res) => { ownOrDesk(req); res.json(await Patient.findById(req.params.id)); });
const PATIENT_FIELDS = ['name', 'mobile', 'email', 'age', 'gender', 'address'];
app.post('/api/patients', allow(...DESK), async (req, res) => res.status(201).json(await createPatient(pick(req.body, PATIENT_FIELDS))));
app.put('/api/patients/:id', auth(), async (req, res) => {
  ownOrDesk(req);
  res.json(await Patient.findByIdAndUpdate(req.params.id, pick(req.body, PATIENT_FIELDS), { returnDocument: 'after', runValidators: true }));
});

/* ===================== CATALOGUE (doctors, specialities, services, offers, camps) ===================== */
function catalogue(path, Model, fields, { roles = [], publicFilter, populate = '', sort = 'createdAt', softDelete } = {}) {
  app.get(`/api/${path}`, auth(true), async (req, res) => {
    const manage = req.user && (req.user.role === 'SUPER_ADMIN' || roles.includes(req.user.role));
    res.json(await Model.find(manage && req.query.all ? {} : publicFilter()).populate(populate).sort(sort));
  });
  app.post(`/api/${path}`, allow(...roles), async (req, res) => {
    const doc = await Model.create(pick(req.body, fields)); audit(req, `Created ${path}`, doc._id); res.status(201).json(doc);
  });
  app.put(`/api/${path}/:id`, allow(...roles), async (req, res) => {
    const doc = await Model.findById(req.params.id);
    if (!doc) fail(404, 'Not found');
    doc.set(pick(req.body, fields)); await doc.save(); audit(req, `Updated ${path}`, doc._id); res.json(doc);
  });
  if (softDelete) app.delete(`/api/${path}/:id`, allow(...roles), async (req, res) => {
    await Model.findByIdAndUpdate(req.params.id, { active: false }); audit(req, `Deactivated ${path}`, req.params.id); res.json({ message: 'Deactivated' });
  });
}
const active = () => ({ active: true });
catalogue('doctors', Doctor, ['name', 'qualifications', 'specialization', 'photo', 'fee', 'type', 'availability', 'workingDays', 'slots', 'specialities', 'active'], { publicFilter: active, populate: 'specialities', softDelete: true });
catalogue('specialities', Speciality, ['name', 'icon', 'image', 'description', 'consultationInfo', 'active'], { publicFilter: active, softDelete: true });
catalogue('services', Service, ['name', 'category', 'description', 'price', 'discountPct', 'isModule', 'active'], { roles: ['LAB_STAFF', 'DAYCARE_STAFF'], publicFilter: active });
catalogue('offers', Offer, ['title', 'service', 'percentage', 'startDate', 'endDate', 'description', 'active'], { roles: ['MARKETING_STAFF'], publicFilter: () => ({ active: true, startDate: { $lte: today() }, endDate: { $gte: today() } }), softDelete: true });
catalogue('advertisements', Advertisement, ['title', 'subtitle', 'badge', 'ctaText', 'ctaLink', 'theme', 'image', 'startDate', 'endDate', 'active'], { roles: ['MARKETING_STAFF'], publicFilter: () => ({ active: true, startDate: { $lte: today() }, endDate: { $gte: today() } }), softDelete: true });
catalogue('camps', HealthCamp, ['name', 'date', 'timing', 'location', 'description', 'facilities', 'image', 'published', 'completed'], { roles: ['MARKETING_STAFF'], publicFilter: () => ({ published: true }), sort: 'date' });

app.post('/api/camps/:id/register', publicLimit, async (req, res) => {
  const camp = await HealthCamp.findById(req.params.id);
  if (!camp?.published || camp.completed || camp.date < today()) fail(400, 'Registration is closed for this camp');
  await CampRegistration.create({ ...pick(req.body, ['name', 'mobile', 'age']), camp: camp._id });
  res.status(201).json({ message: 'You are registered for ' + camp.name });
});
app.get('/api/camp-registrations', allow('MARKETING_STAFF'), async (req, res) => res.json(await CampRegistration.find().populate('camp', 'name date').sort('-createdAt')));
app.patch('/api/camp-registrations/:id', allow('MARKETING_STAFF'), async (req, res) => res.json(await CampRegistration.findByIdAndUpdate(req.params.id, { attended: !!req.body.attended }, { returnDocument: 'after' })));

/* ===================== APPOINTMENTS ===================== */
async function checkSlot(doctorId, date, time) {
  const doctor = await Doctor.findById(doctorId);
  if (!doctor?.active) fail(400, 'Select an available doctor');
  if (!date || date < today()) fail(400, 'Choose today or a future date');
  if (!doctor.workingDays.includes(new Date(date + 'T00:00:00Z').getUTCDay())) fail(400, `${doctor.name} is not available on that day`);
  if (!doctor.slots.includes(time)) fail(400, 'Choose a valid time slot');
  if (date === today() && time <= nowTime()) fail(400, 'That time has already passed');
}
app.get('/api/slots', async (req, res) => {
  const doctor = await Doctor.findById(req.query.doctor);
  const date = String(req.query.date || '');
  if (!doctor?.active || !date) return res.json([]);
  if (!doctor.workingDays.includes(new Date(date + 'T00:00:00Z').getUTCDay())) return res.json([]);
  const taken = await Appointment.find({ doctor: doctor._id, date, slotTaken: true }).distinct('time');
  res.json(doctor.slots.filter((s) => !taken.includes(s) && (date !== today() || s > nowTime())));
});
app.get('/api/appointments', auth(), async (req, res) => {
  const { role, patient, doctor } = req.user;
  let filter;
  if (role === 'PATIENT') filter = { patient };
  else if (role === 'DOCTOR') filter = { doctor };
  else if (['SUPER_ADMIN', 'RECEPTIONIST'].includes(role)) filter = {};
  else fail(403, 'Not allowed');
  const q = Appointment.find(filter).populate('doctor speciality', 'name').sort('-date -time').limit(500);
  if (role === 'PATIENT') q.select('-doctorNotes -history');
  res.json(await q);
});
app.post('/api/appointments', publicLimit, auth(true), async (req, res) => {
  const data = pick(req.body, ['name', 'mobile', 'email', 'age', 'gender', 'doctor', 'speciality', 'date', 'time', 'reason']);
  if (!data.speciality) delete data.speciality;
  await checkSlot(data.doctor, data.date, data.time);
  const patient = await patientFor(req, data);
  const apt = new Appointment({ ...data, patient: patient._id, reference: await nextId('APT') });
  log(apt, req, 'Booked');
  try { await apt.save(); } catch (e) { if (e.code === 11000) fail(409, 'That slot was just booked. Please choose another.'); throw e; }
  notify('Appointment booking', [data.email, admin()], `Appointment ${apt.reference} received`, `${data.name}, your request for ${data.date} ${data.time} is pending confirmation.`);
  res.status(201).json({ reference: apt.reference, status: apt.status });
});
async function changeAppointment(req, res) {
  const apt = await Appointment.findById(req.params.id);
  if (!apt) fail(404, 'Appointment not found');
  const { role, patient, doctor } = req.user;
  if (role === 'PATIENT') {
    if (String(apt.patient) !== String(patient) || req.body.status !== 'Cancelled' || ['Completed', 'Patient Arrived'].includes(apt.status)) fail(403, 'You can only cancel your upcoming appointment');
  } else if (role === 'DOCTOR') {
    if (String(apt.doctor) !== String(doctor)) fail(403, 'This is not your patient');
  } else if (!['SUPER_ADMIN', 'RECEPTIONIST'].includes(role)) fail(403, 'Not allowed');
  const allowed = role === 'PATIENT' ? ['status'] : role === 'DOCTOR' ? ['status', 'doctorNotes'] : ['status', 'doctor', 'date', 'time', 'doctorNotes'];
  const changes = pick(req.body, allowed);
  if (role === 'DOCTOR' && changes.status && !['Completed', 'No Show', 'Patient Arrived'].includes(changes.status)) fail(403, 'Reception manages this status');
  const moved = ['doctor', 'date', 'time'].some((k) => changes[k] && String(changes[k]) !== String(apt[k]));
  if (moved) await checkSlot(changes.doctor || apt.doctor, changes.date || apt.date, changes.time || apt.time);
  if (moved && (changes.date || changes.time) && !changes.status) changes.status = 'Rescheduled';
  apt.set(changes);
  apt.slotTaken = !['Cancelled', 'No Show'].includes(apt.status);
  log(apt, req, Object.entries(changes).filter(([k]) => k !== 'doctorNotes').map(([k, v]) => (k === 'doctor' ? 'Doctor reassigned' : `${k}: ${v}`)).join(', ') || 'Notes updated');
  try { await apt.save(); } catch (e) { if (e.code === 11000) fail(409, 'That slot is already booked'); throw e; }
  if (apt.status === 'Completed') await serviceCompleted(apt.patient);
  if (changes.status === 'Confirmed') notify('Appointment confirmation', [apt.email], `Appointment ${apt.reference} confirmed`, `Confirmed for ${apt.date} at ${apt.time}.`);
  audit(req, 'Appointment updated', apt.reference);
  res.json(apt);
}
app.put('/api/appointments/:id', auth(), changeAppointment);
app.patch('/api/appointments/:id/status', auth(), changeAppointment);

/* ===================== ENQUIRIES ===================== */
const DEPT = { LAB_STAFF: 'Laboratory', PHARMACY_STAFF: 'Pharmacy', DAYCARE_STAFF: 'Day Care' };
function enquiryScope(user) {
  if (user.role === 'PATIENT') return { patient: user.patient };
  if (user.role === 'DOCTOR') return { doctor: user.doctor };
  if (DEPT[user.role]) return { type: DEPT[user.role] };
  if (['SUPER_ADMIN', 'RECEPTIONIST'].includes(user.role)) return {};
  return fail(403, 'Not allowed');
}
app.get('/api/enquiries', auth(), async (req, res) => {
  const q = Enquiry.find(enquiryScope(req.user)).populate('doctor speciality service', 'name').sort('-createdAt').limit(500);
  if (req.user.role === 'PATIENT') q.select('-notes -history');
  res.json(await q);
});
app.post('/api/enquiries', publicLimit, auth(true), async (req, res) => {
  const data = pick(req.body, ['type', 'name', 'mobile', 'subject', 'message', 'speciality', 'service', 'preferredDate', 'prescription']);
  ['speciality', 'service'].forEach((k) => { if (!data[k]) delete data[k]; });
  if (data.prescription && !/^data:(image\/(png|jpeg)|application\/pdf);base64,/.test(data.prescription)) fail(400, 'Prescription must be a JPG, PNG or PDF');
  const patient = await patientFor(req, data);
  const enquiry = await Enquiry.create({ ...data, patient: patient._id, hasPrescription: !!data.prescription, reference: await nextId('ENQ') });
  notify('New service enquiry', [admin()], `New ${enquiry.type} enquiry ${enquiry.reference}`, `${enquiry.name} (${enquiry.mobile})`);
  res.status(201).json({ reference: enquiry.reference });
});
app.patch('/api/enquiries/:id', allow(...DESK, 'DOCTOR', ...Object.keys(DEPT)), async (req, res) => {
  const enquiry = await Enquiry.findOne({ _id: req.params.id, ...enquiryScope(req.user) });
  if (!enquiry) fail(404, 'Enquiry not found');
  enquiry.set(pick(req.body, ['status', 'notes', ...(['SUPER_ADMIN', 'RECEPTIONIST'].includes(req.user.role) ? ['doctor'] : [])]));
  log(enquiry, req, `Status: ${enquiry.status}`);
  await enquiry.save();
  if (enquiry.status === 'Completed') await serviceCompleted(enquiry.patient);
  res.json(enquiry);
});
app.get('/api/enquiries/:id/prescription', allow('PHARMACY_STAFF', ...DESK), async (req, res) => {
  const e = await Enquiry.findOne({ _id: req.params.id, ...enquiryScope(req.user) }).select('+prescription');
  if (!e?.prescription) fail(404, 'No prescription');
  audit(req, 'Viewed prescription', e.reference);
  res.json({ file: e.prescription });
});

/* ===================== CALLBACK / CONSULTATION REQUESTS ===================== */
app.get('/api/consultations', auth(), async (req, res) => {
  const { role, patient, doctor } = req.user;
  const filter = role === 'PATIENT' ? { patient } : role === 'DOCTOR' ? { doctor } : ['SUPER_ADMIN', 'RECEPTIONIST'].includes(role) ? {} : fail(403, 'Not allowed');
  const q = ConsultationRequest.find(filter).populate('doctor staff', 'name').sort('-createdAt').limit(500);
  if (role === 'PATIENT') q.select('-notes -history');
  res.json(await q);
});
app.post('/api/consultations', publicLimit, auth(true), async (req, res) => {
  const data = pick(req.body, ['name', 'mobile', 'type', 'preferredDate', 'preferredTime', 'reason']);
  const patient = await patientFor(req, data);
  const call = await ConsultationRequest.create({ ...data, patient: patient._id, reference: await nextId('CB') });
  notify('Callback request', [admin()], `Callback request ${call.reference}`, `${call.name} (${call.mobile})`);
  res.status(201).json({ reference: call.reference });
});
app.put('/api/consultations/:id', allow(...DESK, 'DOCTOR'), async (req, res) => {
  const filter = { _id: req.params.id, ...(req.user.role === 'DOCTOR' && { doctor: req.user.doctor }) };
  const call = await ConsultationRequest.findOne(filter);
  if (!call) fail(404, 'Request not found');
  const changes = pick(req.body, req.user.role === 'DOCTOR' ? ['status', 'notes'] : ['status', 'notes', 'doctor', 'staff']);
  ['doctor', 'staff'].forEach((k) => { if (changes[k] === '') changes[k] = null; });
  if (changes.doctor && call.status === 'New' && (!changes.status || changes.status === 'New')) changes.status = 'Assigned';
  call.set(changes); log(call, req, `Status: ${call.status}`); await call.save();
  res.json(call);
});

/* ===================== FOLLOW-UP CRM ===================== */
const fuScope = (u) => (u.role === 'DOCTOR' ? { doctor: u.doctor } : {});
const FU_FIELDS = ['patient', 'name', 'mobile', 'requestType', 'staff', 'doctor', 'previousContact', 'nextDate', 'reason', 'notes', 'status'];
const clean = (body) => { const d = pick(body, FU_FIELDS); ['patient', 'staff', 'doctor'].forEach((k) => { if (d[k] === '') d[k] = null; }); return d; };
app.get('/api/followups', allow(...DESK, 'DOCTOR'), async (req, res) => res.json(await FollowUp.find(fuScope(req.user)).populate('doctor staff', 'name').sort('nextDate').limit(500)));
app.post('/api/followups', allow(...DESK, 'DOCTOR'), async (req, res) => {
  const data = clean(req.body);
  if (req.user.role === 'DOCTOR') data.doctor = req.user.doctor;
  const fu = new FollowUp(data); log(fu, req, 'Created'); await fu.save(); res.status(201).json(fu);
});
async function changeFollowUp(req, res) {
  const fu = await FollowUp.findOne({ _id: req.params.id, ...fuScope(req.user) });
  if (!fu) fail(404, 'Follow-up not found');
  const data = clean(req.body);
  if (req.user.role === 'DOCTOR') delete data.doctor;
  if (['Contacted', 'Completed'].includes(data.status)) data.previousContact = today();
  fu.set(data); log(fu, req, `${fu.status}, next ${fu.nextDate}${data.notes ? ' - ' + data.notes : ''}`); await fu.save(); res.json(fu);
}
app.put('/api/followups/:id', allow(...DESK, 'DOCTOR'), changeFollowUp);
app.patch('/api/followups/:id/status', allow(...DESK, 'DOCTOR'), changeFollowUp);
app.post('/api/followups/:id/remind', allow(...DESK), async (req, res) => {
  const fu = await FollowUp.findById(req.params.id);
  if (!fu) fail(404, 'Follow-up not found');
  await notify('Follow-up reminder', [admin()], `Follow-up due: ${fu.name}`, `${fu.reason} on ${fu.nextDate}`);
  res.json({ message: 'Reminder recorded in notification log' });
});

/* ===================== URGENT ASSISTANCE ===================== */
app.get('/api/emergencies', allow(...DESK, 'DOCTOR'), async (req, res) => res.json(await EmergencyRequest.find(req.user.role === 'DOCTOR' ? { doctor: req.user.doctor } : {}).populate('doctor', 'name').sort('-createdAt').limit(500)));
app.post('/api/emergencies', limiter(30), auth(true), async (req, res) => {
  const data = pick(req.body, ['name', 'mobile', 'concern', 'description', 'location', 'preferredTime']);
  const patient = await patientFor(req, data);
  const em = await EmergencyRequest.create({ ...data, patient: patient._id, reference: await nextId('EM'), history: [{ by: 'Website', action: 'Submitted' }] });
  notify('Urgent assistance request', [admin(), process.env.DOCTOR_EMAIL], 'URGENT PATIENT REQUEST – PULSE HEALTH CARE',
    `Request ID: ${em.reference}\nPatient: ${em.name}\nMobile: ${em.mobile}\nCategory: ${em.concern}\nDate: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}\nPriority: URGENT\nDashboard: /admin/emergencies`);
  res.status(201).json({ reference: em.reference });
});
async function changeEmergency(req, res) {
  const em = await EmergencyRequest.findOne({ _id: req.params.id, ...(req.user.role === 'DOCTOR' && { doctor: req.user.doctor }) });
  if (!em) fail(404, 'Request not found');
  const changes = pick(req.body, ['status', 'notes', 'referredTo', ...(req.user.role === 'DOCTOR' ? [] : ['doctor'])]);
  if (changes.doctor === '') changes.doctor = null;
  if (changes.doctor && ['New', 'Acknowledged'].includes(em.status) && !changes.status) changes.status = 'Assigned';
  em.set(changes); log(em, req, changes.doctor ? 'Doctor assigned' : `Status: ${em.status}`); await em.save();
  audit(req, 'Emergency updated', em.reference); res.json(em);
}
app.patch('/api/emergencies/:id/status', allow(...DESK, 'DOCTOR'), changeEmergency);
app.post('/api/emergencies/:id/assign', allow(...DESK), changeEmergency);

/* ===================== LOYALTY & PAYMENTS ===================== */
const loyaltyAccess = (req) => { if (req.user.role === 'PATIENT' ? String(req.user.patient) !== req.params.patientId : !['SUPER_ADMIN', 'ACCOUNTS_STAFF', 'RECEPTIONIST'].includes(req.user.role)) fail(403, 'Not allowed'); };
app.get('/api/loyalty/:patientId', auth(), async (req, res) => {
  loyaltyAccess(req); await expirePoints(req.params.patientId);
  const account = (await LoyaltyAccount.findOne({ patient: req.params.patientId }).lean()) || { available: 0, earned: 0, redeemed: 0 };
  const { minRedeem } = await settings();
  res.json({ ...account, minRedeem, tier: account.earned >= 1500 ? 'Platinum' : account.earned >= 500 ? 'Gold' : 'Silver' });
});
app.get('/api/loyalty/:patientId/transactions', auth(), async (req, res) => { loyaltyAccess(req); res.json(await LoyaltyTransaction.find({ patient: req.params.patientId }).sort('-createdAt')); });
// Services waiting for verification
app.get('/api/loyalty-eligible', allow('ACCOUNTS_STAFF'), async (req, res) => {
  const done = new Set(await LoyaltyTransaction.find({ key: { $exists: true } }).distinct('key'));
  const [apts, enqs] = await Promise.all([Appointment.find({ status: 'Completed' }).lean(), Enquiry.find({ status: 'Completed', patient: { $ne: null } }).lean()]);
  res.json([
    ...apts.map((a) => ({ _id: a._id, key: `apt:${a._id}`, kind: 'appointmentId', reference: a.reference, name: a.name, service: 'Consultation' })),
    ...enqs.map((e) => ({ _id: e._id, key: `enq:${e._id}`, kind: 'enquiryId', reference: e.reference, name: e.name, service: e.type })),
  ].filter((x) => !done.has(x.key)));
});
app.post('/api/loyalty/award', allow('ACCOUNTS_STAFF', ...DESK), async (req, res) => {
  const { appointmentId, enquiryId, patientId, points, note } = req.body;
  const rules = await settings();
  try {
    if (appointmentId || enquiryId) {
      const item = appointmentId ? await Appointment.findById(appointmentId) : await Enquiry.findById(enquiryId);
      if (item?.status !== 'Completed') fail(400, 'Points are given only after the service is completed');
      await addPoints(item.patient, 'Earn', appointmentId ? rules.visitPoints : rules.servicePoints, `Verified ${item.reference}`, `${appointmentId ? 'apt' : 'enq'}:${item._id}`, req.user.name);
    } else {
      if (req.user.role !== 'SUPER_ADMIN') fail(403, 'Only the owner can give bonus points');
      if (!Number.isInteger(Number(points)) || Number(points) <= 0 || !(await Patient.exists({ _id: patientId }))) fail(400, 'Choose a patient and positive points');
      await addPoints(patientId, 'Bonus', Number(points), note || 'Bonus', undefined, req.user.name);
    }
  } catch (e) { if (e.code === 11000) fail(409, 'Points were already given for this service'); throw e; }
  audit(req, 'Points awarded', appointmentId || enquiryId || patientId);
  res.status(201).json({ message: 'Points credited' });
});
app.post('/api/loyalty/redeem', allow('ACCOUNTS_STAFF'), async (req, res) => {
  const points = Number(req.body.points);
  const { minRedeem } = await settings();
  if (!Number.isInteger(points) || points < minRedeem) fail(400, `Minimum redemption is ${minRedeem} points`);
  await expirePoints(req.body.patientId);
  const account = await LoyaltyAccount.findOneAndUpdate({ patient: req.body.patientId, available: { $gte: points } }, { $inc: { available: -points, redeemed: points } }, { returnDocument: 'after' }); // atomic
  if (!account) fail(400, 'Not enough points');
  await LoyaltyTransaction.create({ patient: account.patient, type: 'Redeem', points: -points, note: req.body.note || 'Redeemed', by: req.user.name });
  res.json(account);
});
app.post('/api/loyalty/reverse/:id', allow(), async (req, res) => {
  const tx = await LoyaltyTransaction.findById(req.params.id);
  if (!tx || !['Earn', 'Bonus', 'Referral'].includes(tx.type)) fail(400, 'Only credits can be reversed');
  let rev;
  try { rev = await LoyaltyTransaction.create({ patient: tx.patient, type: 'Reversal', points: -tx.points, note: `Reversed: ${tx.note}`, by: req.user.name, key: `rev:${tx._id}` }); }
  catch (e) { if (e.code === 11000) fail(409, 'Already reversed'); throw e; }
  const ok = await LoyaltyAccount.findOneAndUpdate({ patient: tx.patient, available: { $gte: tx.points } }, { $inc: { available: -tx.points, earned: -tx.points } });
  if (!ok) { await rev.deleteOne(); fail(400, 'Points already used; cannot reverse'); }
  res.json({ message: 'Transaction reversed' });
});
app.get('/api/payments', allow('ACCOUNTS_STAFF'), async (req, res) => res.json(await PaymentRecord.find().populate('patient', 'name patientId').sort('-createdAt')));
app.post('/api/payments', allow('ACCOUNTS_STAFF'), async (req, res) => res.status(201).json(await PaymentRecord.create(pick(req.body, ['patient', 'amount', 'service', 'reference']))));
app.patch('/api/payments/:id', allow('ACCOUNTS_STAFF'), async (req, res) => res.json(await PaymentRecord.findByIdAndUpdate(req.params.id, pick(req.body, ['status']), { returnDocument: 'after', runValidators: true })));

/* ===================== REFERRALS ===================== */
app.get('/api/referrals', auth(), async (req, res) => {
  const { role, patient } = req.user;
  const filter = role === 'PATIENT' ? { referrer: patient } : ['SUPER_ADMIN', 'MARKETING_STAFF', 'RECEPTIONIST'].includes(role) ? {} : fail(403, 'Not allowed');
  const fields = role === 'PATIENT' ? 'name' : 'name patientId';
  res.json(await Referral.find(filter).populate('referrer referred', fields).sort('-createdAt'));
});
app.post('/api/referrals', allow(...DESK), async (req, res) => {
  const referrer = await Patient.findOne({ referralCode: String(req.body.code || '').toUpperCase() });
  const referred = await Patient.findOne({ patientId: String(req.body.patientId || '') });
  if (!referrer || !referred) fail(400, 'Check the referral code and patient ID');
  if (referrer.mobile === referred.mobile) fail(400, 'Self-referral is not allowed');
  if (await Referral.exists({ referred: referred._id })) fail(409, 'This patient is already referred');
  if (await Appointment.exists({ patient: referred._id, status: 'Completed' })) fail(400, 'Not a new patient');
  res.status(201).json(await Referral.create({ referrer: referrer._id, referred: referred._id, code: referrer.referralCode }));
});
app.patch('/api/referrals/:id/approve', allow(), async (req, res) => {
  const referral = await Referral.findOneAndUpdate({ _id: req.params.id, status: { $in: ['Pending Verification', 'Eligible'] } }, { status: 'Reward Credited', $push: { history: { by: req.user.name, action: 'Verified and credited' } } });
  if (!referral) fail(400, 'Referral is not ready. The new patient must complete a service first.');
  const { referralPoints } = await settings();
  await addPoints(referral.referrer, 'Referral', referralPoints, 'Referral reward', `ref:${referral._id}`, req.user.name);
  notify('Referral reward approval', [(await Patient.findById(referral.referrer))?.email], 'Referral reward credited', `${referralPoints} points added.`);
  res.json({ message: `${referralPoints} points credited` });
});
app.patch('/api/referrals/:id/reject', allow(), async (req, res) => {
  const r = await Referral.findOneAndUpdate({ _id: req.params.id, status: { $ne: 'Reward Credited' } }, { status: 'Rejected', $push: { history: { by: req.user.name, action: 'Rejected' } } });
  if (!r) fail(400, 'Cannot reject');
  res.json({ message: 'Referral rejected' });
});

/* ===================== STAFF, SETTINGS, LOGS ===================== */
app.get('/api/staff', allow(), async (req, res) => res.json(await User.find({ role: { $ne: 'PATIENT' } }).populate('doctor', 'name')));
app.get('/api/staff-options', allow(...DESK), async (req, res) => res.json(await User.find({ role: { $in: STAFF }, active: true }).select('name role')));
app.post('/api/staff', allow(), async (req, res) => {
  const { name, email, password, role, doctor } = req.body;
  if (!STAFF.includes(role) || String(password || '').length < 8) fail(400, 'Choose a staff role and a password of 8+ characters');
  const user = await User.create({ name, email, role, doctor: doctor || undefined, password: await bcrypt.hash(password, 10) });
  audit(req, 'Staff created', user.email); res.status(201).json({ _id: user._id });
});
app.patch('/api/staff/:id', allow(), async (req, res) => {
  if (String(req.user._id) === req.params.id) fail(400, 'You cannot deactivate yourself');
  await User.findOneAndUpdate({ _id: req.params.id, role: { $ne: 'PATIENT' } }, { active: !!req.body.active });
  audit(req, 'Staff status changed', req.params.id); res.json({ message: 'Updated' });
});
app.get('/api/settings/public', async (req, res) => { const s = await settings(); res.json(pick(s, ['hospitalPhone', 'whatsapp', 'address', 'ownerName', 'ownerTitle', 'ownerPhoto', 'ownerMessage'])); });
app.get('/api/settings', allow(), async (req, res) => res.json(await settings()));
app.put('/api/settings', allow(), async (req, res) => {
  const s = await settings();
  s.set(pick(req.body, ['hospitalPhone', 'whatsapp', 'address', 'about', 'ownerName', 'ownerTitle', 'ownerPhoto', 'ownerMessage', 'visitPoints', 'servicePoints', 'referralPoints', 'minRedeem', 'expiryDays']));
  await s.save(); audit(req, 'Settings updated', 'main'); res.json(s);
});
app.get('/api/notifications', allow(...DESK), async (req, res) => res.json(await Notification.find().sort('-createdAt').limit(200)));
app.get('/api/audit-logs', allow(), async (req, res) => res.json(await AuditLog.find().sort('-createdAt').limit(200)));

/* ===================== DASHBOARD ===================== */
const openFu = { status: { $nin: ['Completed', 'Cancelled'] } };
const range = (req) => {
  const { from, to } = req.query; const r = {};
  if (from) r.$gte = new Date(from + 'T00:00:00+05:30');
  if (to) r.$lte = new Date(to + 'T23:59:59+05:30');
  return Object.keys(r).length ? { createdAt: r } : {};
};
app.get('/api/alerts', allow(...DESK, 'DOCTOR'), async (req, res) => {
  const own = fuScope(req.user);
  res.json({
    emergencies: await EmergencyRequest.countDocuments({ ...own, status: 'New' }),
    today: await FollowUp.countDocuments({ ...own, ...openFu, nextDate: today() }),
    overdue: await FollowUp.countDocuments({ ...own, ...openFu, nextDate: { $lt: today() } }),
  });
});
app.get('/api/dashboard/stats', allow(...DESK, 'MARKETING_STAFF'), async (req, res) => {
  const d = range(req);
  const count = (M, f = {}) => M.countDocuments({ ...d, ...f });
  const points = await LoyaltyTransaction.aggregate([{ $match: { ...d, points: { $gt: 0 } } }, { $group: { _id: null, n: { $sum: '$points' } } }]);
  const stats = {
    'Total patients': await count(Patient), 'Total appointments': await count(Appointment),
    "Today's appointments": await Appointment.countDocuments({ date: today(), slotTaken: true }),
    'Pending appointments': await count(Appointment, { status: 'Pending' }), 'New enquiries': await count(Enquiry, { status: 'New' }),
    'Pending callbacks': await count(ConsultationRequest, { status: { $in: ['New', 'Assigned', 'Callback Pending'] } }),
    'Emergency requests': await count(EmergencyRequest, { status: { $nin: ['Resolved', 'Closed'] } }),
    'Pending follow-ups': await FollowUp.countDocuments(openFu), 'Overdue follow-ups': await FollowUp.countDocuments({ ...openFu, nextDate: { $lt: today() } }),
    'Total doctors': await Doctor.countDocuments({ active: true }),
    'Active offers': await Offer.countDocuments({ active: true, startDate: { $lte: today() }, endDate: { $gte: today() } }),
    'Upcoming camps': await HealthCamp.countDocuments({ published: true, completed: false, date: { $gte: today() } }),
    'Total referrals': await count(Referral), 'Loyalty points issued': points[0]?.n || 0,
  };
  res.json(stats);
});
app.get('/api/dashboard/charts', allow(...DESK, 'MARKETING_STAFF'), async (req, res) => {
  const d = range(req);
  const group = async (M, id) => (await M.aggregate([{ $match: d }, { $group: { _id: id, value: { $sum: 1 } } }, { $sort: { _id: 1 } }])).map((x) => ({ label: x._id, value: x.value }));
  const month = { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: 'Asia/Kolkata' } };
  res.json({
    'Monthly appointments': await group(Appointment, { $substrBytes: ['$date', 0, 7] }),
    'Service-wise enquiries': await group(Enquiry, '$type'),
    'Patient registrations': await group(Patient, month),
    'Referral performance': await group(Referral, '$status'),
    'Follow-up completion': await group(FollowUp, '$status'),
  });
});

/* ===================== ERRORS ===================== */
app.use('/api', (req, res) => res.status(404).json({ message: 'API route not found' }));
app.use((err, req, res, next) => {
  if (err.code === 11000) return res.status(409).json({ message: 'This record already exists' });
  if (err.name === 'ValidationError') return res.status(400).json({ message: Object.values(err.errors).map((e) => e.message).join('. ') });
  if (err.name === 'CastError') return res.status(400).json({ message: 'Invalid value: ' + err.path });
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ message: status === 500 ? 'Something went wrong on the server' : err.message });
});

// Sample banners are added on their own, so an existing demo database also gets them
async function seedBanners() {
  if (await Advertisement.exists({})) return;
  const dates = { startDate: addDays(-1), endDate: addDays(90) };
  await Advertisement.insertMany([
    { title: '5% off on laboratory tests', subtitle: 'Sugar, thyroid and lipid profile tests. Sample offer.', badge: 'LAB OFFER', ctaText: 'View tests', ctaLink: '/services', theme: 'violet', ...dates },
    { title: '10% off on Day Care services', subtitle: 'Comfortable short-stay care. Sample offer.', badge: 'DAY CARE', ctaText: 'Enquire now', ctaLink: '/services', theme: 'ocean', ...dates },
    { title: 'Free BP Check-up Camp', subtitle: 'Reserve your place before it fills up.', badge: 'FREE CAMP', ctaText: 'Register', ctaLink: '/camps', theme: 'emerald', ...dates },
    { title: 'Invite a friend, earn Pulse points', subtitle: 'Points are added after your friend completes a service.', badge: 'REWARDS', ctaText: 'My referral code', ctaLink: '/patient/referrals', theme: 'sunset', ...dates },
  ]);
}

/* ===================== DEMO SEED (runs once, fictional data) ===================== */
async function seed() {
  if (await User.exists({})) return;
  await settings();
  await Setting.updateOne({ key: 'main' }, { address: 'Shivamogga, Karnataka, India', about: 'A healthcare centre in Shivamogga offering consultation, laboratory, pharmacy and day care support.' });
  const specs = await Speciality.insertMany([
    ['Pharmacy', 'Pill', 'Medicine availability and prescription enquiries.'], ['Diabetic Care', 'Droplet', 'Regular sugar monitoring and diabetes follow-up.'],
    ['Thyroid Care', 'Activity', 'Thyroid consultation, testing and review.'], ['Asthma Care', 'Wind', 'Asthma consultation and inhaler guidance.'],
    ['BP Management', 'Gauge', 'Blood pressure checks and ongoing management.'], ['Cardiac Care', 'HeartPulse', 'Heart health consultation and review.'],
    ['Respiratory Care', 'Stethoscope', 'Care for breathing and lung concerns.'], ['Renal Care', 'ShieldPlus', 'Kidney health consultation and monitoring.'],
  ].map(([name, icon, description]) => ({ name, icon, description, consultationInfo: 'By appointment. Timings as per doctor availability.' })));
  const everyDay = [0, 1, 2, 3, 4, 5, 6];
  const [varun, asha] = await Doctor.insertMany([
    { name: 'Dr. Varun', qualifications: 'Sample qualification', specialization: 'General Physician', fee: 300, workingDays: everyDay, specialities: specs.slice(1).map((s) => s._id), availability: 'Morning and evening' },
    { name: 'Dr. Asha (sample)', qualifications: 'Sample qualification', specialization: 'Cardiologist', type: 'Visiting', fee: 500, workingDays: everyDay, specialities: [specs[5]._id, specs[4]._id], availability: 'Visiting' },
  ]);
  await Service.insertMany([
    ['OP Consultation', 'OP Consultation', 'Consult our doctors by appointment.', 300, 0, true], ['Laboratory', 'Laboratory', 'Diagnostic tests and reports.', undefined, 0, true],
    ['Pharmacy', 'Pharmacy', 'Medicine and prescription enquiries.', undefined, 0, true], ['Day Care', 'Day Care', 'Short-stay care and observation.', undefined, 0, true],
    ['Fasting Blood Sugar', 'Laboratory', 'Sample test', 100, 5], ['Thyroid Profile', 'Laboratory', 'Sample test', 450, 5], ['Lipid Profile', 'Laboratory', 'Sample test', 600, 5],
    ['Observation Bed', 'Day Care', 'Sample day care service', 800, 10], ['Nebulisation', 'Day Care', 'Sample day care service', 150, 10],
  ].map(([name, category, description, price, discountPct, isModule = false]) => ({ name, category, description, price, discountPct, isModule })));

  const people = [['Ravi Kumar', 'patient@pulsehealthcare.demo'], ['Lakshmi Devi', ''], ['Imran Khan', ''], ['Sneha Rao', ''], ['Manjunath G', '']];
  const pts = [];
  for (const [i, [name, email]] of people.entries()) pts.push(await createPatient({ name, email, mobile: `900000000${i + 1}`, age: 30 + i * 7, gender: i % 2 ? 'Female' : 'Male' }));
  const users = [
    ['Owner', 'admin', 'Admin@123', 'SUPER_ADMIN'], ['Reception One', 'reception', 'Reception@123', 'RECEPTIONIST'], ['Reception Two', 'reception2', 'Reception@123', 'RECEPTIONIST'],
    ['Dr. Varun', 'doctor', 'Doctor@123', 'DOCTOR', varun._id], ['Dr. Asha (sample)', 'doctor2', 'Doctor@123', 'DOCTOR', asha._id],
    ['Lab Staff', 'lab', 'Lab@123', 'LAB_STAFF'], ['Pharmacy Staff', 'pharmacy', 'Pharmacy@123', 'PHARMACY_STAFF'], ['Day Care Staff', 'daycare', 'Daycare@123', 'DAYCARE_STAFF'],
    ['Marketing Staff', 'marketing', 'Marketing@123', 'MARKETING_STAFF'], ['Accounts Staff', 'accounts', 'Accounts@123', 'ACCOUNTS_STAFF'],
  ];
  for (const [name, id, pw, role, doctor] of users) await User.create({ name, email: `${id}@pulsehealthcare.demo`, password: await bcrypt.hash(pw, 10), role, doctor });
  await User.create({ name: 'Ravi Kumar', email: 'patient@pulsehealthcare.demo', password: await bcrypt.hash('Patient@123', 10), role: 'PATIENT', patient: pts[0]._id });

  const apt = async (p, doctor, days, time, status, reason) => Appointment.create({ reference: await nextId('APT'), patient: p._id, name: p.name, mobile: p.mobile, age: p.age, doctor: doctor._id, date: addDays(days), time, status, reason, history: [{ by: 'Seed', action: 'Booked' }] });
  await apt(pts[0], varun, 0, '09:30', 'Confirmed', 'Sugar review');
  await apt(pts[1], asha, 0, '11:00', 'Pending', 'Heart check-up');
  await apt(pts[2], varun, 1, '10:00', 'Pending', 'Breathing review');
  const done = await apt(pts[4], varun, -1, '17:00', 'Completed', 'BP review');
  await addPoints(pts[0]._id, 'Earn', 250, 'Earlier visits (sample)', undefined, 'Seed');
  await addPoints(pts[4]._id, 'Earn', 50, `Verified ${done.reference}`, `apt:${done._id}`, 'Seed');

  for (const [type, p, message] of [['Laboratory', pts[1], 'Thyroid profile test'], ['Pharmacy', pts[2], 'Monthly BP medicine refill'], ['Day Care', pts[3], 'Nebulisation timings']])
    await Enquiry.create({ reference: await nextId('ENQ'), type, patient: p._id, name: p.name, mobile: p.mobile, message });
  await ConsultationRequest.create({ reference: await nextId('CB'), patient: pts[4]._id, name: pts[4].name, mobile: pts[4].mobile, type: 'Phone', reason: 'BP reading review' });
  for (const [p, days, status, reason] of [[pts[0], 0, 'Pending', 'Sugar report review'], [pts[2], -2, 'No Response', 'Inhaler usage check'], [pts[1], 3, 'Scheduled', 'Repeat thyroid test']])
    await FollowUp.create({ patient: p._id, name: p.name, mobile: p.mobile, requestType: 'Consultation', doctor: varun._id, nextDate: addDays(days), status, reason });
  await Referral.create({ referrer: pts[0]._id, referred: pts[3]._id, code: pts[0].referralCode, status: 'Registered' });
  await Offer.insertMany([
    { title: 'Laboratory Offer', service: 'Laboratory', percentage: 5, startDate: addDays(-5), endDate: addDays(60), description: '5% off on lab tests.' },
    { title: 'Day Care Offer', service: 'Day Care', percentage: 10, startDate: addDays(-5), endDate: addDays(60), description: '10% off on day care services.' },
  ]);
  const [camp] = await HealthCamp.insertMany([
    { name: 'Free BP Check-up Camp', date: addDays(7), timing: '9 AM - 1 PM', location: 'Pulse Health Care, Shivamogga', description: 'Free blood pressure screening.', facilities: 'BP check, sugar guidance' },
    { name: 'Free Sugar Screening Camp', date: addDays(-20), timing: '10 AM - 2 PM', location: 'Shivamogga', description: 'Sample completed camp.', completed: true },
  ]);
  await CampRegistration.create({ camp: camp._id, name: 'Sample Visitor', mobile: '9000000009', age: 52 });
  console.log('Demo data created');
}

mongoose.connect(MONGODB_URI)
  .then(async () => {
    console.log('MongoDB connected');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init())); // build unique indexes first
    if (process.env.SEED_DEMO === 'true' && !PROD) { await seed(); await seedBanners(); }
    app.listen(PORT, () => console.log(`API running on http://localhost:${PORT}`));
  })
  .catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
