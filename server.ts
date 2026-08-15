import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
import nodemailer from "nodemailer";

dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json());

// Lazy-loaded Gemini AI client
let aiClient: any = null;

function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    return null;
  }
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey: apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
  }
  return aiClient;
}

// Intelligent mock predictions if AI API is not configured
function generateMockPrediction(v: any) {
  let score = 95;
  let riskLevel = "Low";
  const factors: string[] = [];

  // Deduct for cancellations/no shows
  const totalCxl = (v.cancellations || 0) + (v.noShows || 0) * 2;
  score -= totalCxl * 12;

  // Response time impact
  if (v.avgResponseTimeHours > 12) {
    score -= 10;
    factors.push("Average check-in response time is slow (> 12 hours).");
  }

  // Lead time impact
  if (v.signupLeadTimeDays <= 1) {
    score -= 15;
    factors.push("Registered very close to the event date (last-minute).");
  }

  // Adjust score boundaries
  if (score < 50) score = 50;
  if (score > 100) score = 100;

  if (score < 75) {
    riskLevel = "High";
  } else if (score < 90) {
    riskLevel = "Medium";
  }

  if (v.noShows > 0) {
    factors.unshift(`Had ${v.noShows} past no-show(s) without notifying staff.`);
  }
  if (v.cancellations > 1) {
    factors.push(`Has cancelled ${v.cancellations} events in the past.`);
  }
  if (factors.length === 0) {
    factors.push("Excellent track record with high attendance rates.");
    factors.push("Rapidly confirms attendance reminders.");
  }

  let outreach = "Send normal automated text reminder 48 hours prior.";
  if (riskLevel === "High") {
    outreach = "Deploy a standby volunteer immediately. Send a personalized administrative SMS, or call directly to verify attendance.";
  } else if (riskLevel === "Medium") {
    outreach = "Send interactive SMS 48 hours prior requiring immediate confirmation, and assign a local standby backup.";
  }

  return {
    riskLevel,
    reliabilityScore: Math.round(score),
    keyFactors: factors,
    recommendedOutreach: outreach
  };
}

// Intelligent mock outreach messaging if AI API is not configured
function generateMockOutreach(v: any, e: any, channel: string) {
  if (channel === "sms") {
    return `Hi ${v.name}! The upcoming Home Run Hitters International event is almost here! Your matched child is so excited to spend the day with you. Can you confirm your attendance at ${e.time}? Reply YES to confirm or NO if you can't make it.`;
  } else {
    // Email
    return `Dear ${v.name},

We are so excited for our upcoming Home Run Hitters International event this Saturday, ${e.date}! 

As a matched "Student Volunteer", you play the most critical role in our organization. You are the helper, mentor, and friend who helps a child with disabilities experience the absolute joy of social inclusion and engaging activities. 

Our children count on their volunteers, and seeing your familiar face makes all the difference. Tommy is so excited to meet you!

Please confirm your attendance by clicking below so we can lock in the pairings. If anything has come up, please let us know immediately so we can make sure every child has a companion.

[Confirm My Attendance]
[Request a Backup]

Thank you for your generous heart,
The Home Run Hitters International Team`;
  }
}

// Demo fallback chat agent
function getDemoResponse(msg: string) {
  const m = msg.toLowerCase();
  if (m.includes("flake") || m.includes("no-show") || m.includes("prevent")) {
    return `### 💡 Recommendation to Tackle No-Shows

Based on operational research for **Home Run Hitters International**, here are the most effective strategies to eliminate flakiness:

1. **Volunteer Guarantee System**:
   * Pair high-risk volunteers with an experienced standby volunteer or have 3-5 standby floaters ready to step in immediately if someone is absent. This ensures no child is left waiting.
2. **"Mission-First" Micro-Reminders**:
   * Instead of dry notices ("You are signed up for Saturday at 9 AM"), send **heart-warming, personalized text reminders** referencing their assigned child: *"Tommy is excited to participate with you this Saturday!"* This triggers empathy and raises commitment levels.
3. **The Interactive 48h/24h Confirmation Loop**:
   * Require active verification 48 hours before the event. If they don't reply within 12 hours, automatically trigger a standby backup volunteer and flag their slot as high risk.
4. **Gamification & "Reliability Score" Badges**:
   * Track reliability on profiles. Volunteers who achieve 100% attendance or early confirmations earn badges like **"Volunteer Star"** or **"Perfect Attendance"** which boosts pride and creates positive community pressure.

Would you like me to draft an outreach message or analyze a volunteer's profile?`;
  }
  if (m.includes("remind") || m.includes("draft") || m.includes("sms") || m.includes("email")) {
    return `### ✉️ Proposed Volunteer Reminders & Outreach

I have prepared custom outreach drafts for our volunteers. To reduce no-shows, reminders should be **mission-oriented**:

**SMS Template (High Impact, Personalized):**
> *"Hey [Name]! The upcoming Home Run Hitters International event is almost here! Your matched child is so excited to spend the day with you. Can you confirm you'll be there at 9 AM? Reply YES to confirm, or NO if you need a standby backup."*

**Email Template (Empathy-Driven):**
> *"Dear [Name],\n\nThis Saturday, our amazing event is starting. As a matched Student Volunteer, you aren't just a helper—you are a child's guide and friend. Tommy is so excited to participate with you!\n\nPlease confirm your spot today so we can guarantee a pairing. If anything has come up, notify us immediately so we can deploy a backup standby volunteer."*

I can customize these templates for any specific volunteer! Let me know who you'd like to draft this for.`;
  }
  return `### 👋 Welcome to Home Run Hitters International AI Co-Pilot!

I am your volunteer engagement assistant, designed specifically to:
1. **Reduce volunteer no-shows** through real-time predictive analytics.
2. **Draft empathy-driven, mission-focused reminders** that raise commitment levels.
3. **Manage backup volunteer pairings** and notify standby floaters instantly.

**How can I assist you today?**
* "How do I lower our volunteer no-show rates?"
* "Draft a backfill SMS message for an open spot."
* "What is a standby backup system and how does it work?"`;
}

// ---------------- API ENDPOINTS ----------------

// Health check
app.get("/api/health", (req, res) => {
  res.json({ status: "ok" });
});

// Admin AI Chat Co-Pilot
app.post("/api/gemini/chat", async (req, res) => {
  const { messages } = req.body;
  const ai = getAiClient();
  if (!ai) {
    const lastMsg = messages[messages.length - 1]?.content || "";
    const demoResponse = getDemoResponse(lastMsg);
    return res.json({ text: demoResponse, isDemo: true });
  }

  try {
    const systemInstruction = `You are the Home Run Hitters International "Anti-No-Show" Co-Pilot and Admin Assistant.
Home Run Hitters International is a non-profit organization that provides individuals with disabilities (especially children) the opportunity to experience social inclusion and recreational events.
Volunteers play key roles, especially "Student Volunteers" who companion kids during events. No-shows are a major issue because kids are left without support, which can affect their experience.
Your goals are to:
1. Help administrators identify high-risk volunteers based on sign-up data and historical responsiveness.
2. Suggest engagement strategies (reminders, gamification, incentives, backup standbys) to decrease no-shows.
3. Draft mission-focused, heartwarming, persuasive messages to volunteers that remind them of their critical impact.
4. Answer questions about volunteer coordination and how to reduce no-shows.

Be professional, warm, supportive, and extremely practical. Keep responses concise, action-oriented, and formatted in clean, professional Markdown. Do not include unneeded metadata.`;

    const formattedContents = messages.map((m: any) => ({
      role: m.role === "user" ? "user" : "model",
      parts: [{ text: m.content }]
    }));

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: formattedContents,
      config: {
        systemInstruction,
      }
    });

    return res.json({ text: response.text || "I didn't receive a response." });
  } catch (error: any) {
    console.error("Gemini Chat Error:", error);
    const lastMsg = messages[messages.length - 1]?.content || "";
    const demoResponse = getDemoResponse(lastMsg);
    return res.json({ text: demoResponse, isDemo: true, error: error.message });
  }
});

// Predict Flake Risk using structured JSON output
app.post("/api/gemini/predict-flake", async (req, res) => {
  const { volunteer } = req.body;
  const ai = getAiClient();
  if (!ai) {
    const mockPrediction = generateMockPrediction(volunteer);
    return res.json({ ...mockPrediction, isDemo: true });
  }

  try {
    const prompt = `Analyze this volunteer's details and predict their attendance risk for our upcoming Home Run Hitters International event.
Home Run Hitters International is a special needs recreational program where volunteers serve as companions to children. Absence has severe impacts because a child will have no volunteer.

Volunteer Profile:
- Name: ${volunteer.name}
- Role: ${volunteer.role}
- Total Signups: ${volunteer.totalSignups}
- Past Completed events: ${volunteer.completedEvents}
- Past Cancellations: ${volunteer.cancellations}
- Past No-Shows: ${volunteer.noShows}
- Last-minute cancellations (under 24h): ${volunteer.lastMinuteCancellations || 0}
- Average Confirmation Response Time (hours): ${volunteer.avgResponseTimeHours}
- Sign-up lead time (days in advance): ${volunteer.signupLeadTimeDays}

Based on these parameters, please return a JSON response containing:
1. "riskLevel": "Low" | "Medium" | "High"
2. "reliabilityScore": an integer from 0 to 100
3. "keyFactors": a list of 2-3 bullet points explaining why they have this risk level
4. "recommendedOutreach": a brief recommendation on how to engage them to prevent no-shows (e.g. "Send early check-in", "Assign standby volunteer")

Return ONLY the raw JSON object.`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            riskLevel: { type: "STRING" },
            reliabilityScore: { type: "INTEGER" },
            keyFactors: {
              type: "ARRAY",
              items: { type: "STRING" }
            },
            recommendedOutreach: { type: "STRING" }
          },
          required: ["riskLevel", "reliabilityScore", "keyFactors", "recommendedOutreach"]
        }
      }
    });

    const result = JSON.parse(response.text.trim());
    return res.json(result);
  } catch (error: any) {
    console.error("Gemini Predict Flake Error:", error);
    const mockPrediction = generateMockPrediction(volunteer);
    return res.json({ ...mockPrediction, isDemo: true, error: error.message });
  }
});

// Generate Custom Outreach Messages
app.post("/api/gemini/generate-outreach", async (req, res) => {
  const { volunteer, event, channel } = req.body;
  const ai = getAiClient();
  if (!ai) {
    const mockMsgBody = generateMockOutreach(volunteer, event, channel);
    return res.json({
      subject: channel === "email" ? `Saturday's Event: Your Matched Child is Counting on You!` : null,
      body: mockMsgBody,
      isDemo: true
    });
  }

  try {
    const prompt = `You are a volunteer engagement co-pilot for Home Run Hitters International, an organization for children with disabilities.
We are drafting a volunteer reminder message for:
- Volunteer: ${volunteer.name} (Role: ${volunteer.role})
- Event: ${event.title} (${event.date} at ${event.time})
- Channel: ${channel === "sms" ? "SMS (short, under 160 characters, high-impact, friendly, personal)" : "Email (warm, heart-warming, friendly, mission-focused, emphasizing the impact on the kids)"}

Emphasize that their assigned child is looking forward to seeing them, and that having a personal volunteer makes the day magical for the child.
Ask them to confirm by replying YES (SMS) or clicking confirm (Email). If they can't make it, ask them to let us know immediately so we can assign a standby backup.

Return a JSON object containing:
1. "subject": for email, null for SMS.
2. "body": the drafted message.`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            subject: { type: "STRING" },
            body: { type: "STRING" }
          },
          required: ["body"]
        }
      }
    });

    const result = JSON.parse(response.text.trim());
    return res.json(result);
  } catch (error: any) {
    console.error("Gemini Outreach Error:", error);
    const mockMsgBody = generateMockOutreach(volunteer, event, channel);
    return res.json({
      subject: channel === "email" ? `Saturday's Event: Your Matched Child is Counting on You!` : null,
      body: mockMsgBody,
      isDemo: true,
      error: error.message
    });
  }
});

// Generate Custom 3-Bullet Volunteer Guide
app.post("/api/gemini/generate-game-plan", async (req, res) => {
  const { volunteerName, volunteerRole, energyStyle, experienceLevel, assignedChild } = req.body;
  const ai = getAiClient();
  if (!ai) {
    // Return high-quality mock game plan
    const mockPlan = `1. **Establish a Quiet connection first**: ${assignedChild.split("(")[0].trim()} can be shy initially. Squat down to eye level, smile, and offer a soft high-five to establish trust before the event starts.
2. **Cheer with Quiet Gestures**: Since they are sensitive to sudden loud noises, use big, silent "jazz hands" or double thumbs-up when they achieve a milestone, instead of shouting.
3. **Patience & Focus**: Keep your companion close. If they get distracted, gently say, "Look over here! Let's get ready!" to guide their focus back.`;
    return res.json({
      plan: mockPlan,
      matchedChild: assignedChild,
      matchedPlayer: assignedChild,
      isDemo: true
    });
  }

  try {
    const prompt = `You are a professional Volunteer Coordination AI for Home Run Hitters International (an organization for kids with disabilities).
    Please generate a customized, 3-bullet "Volunteer Guide" for:
    - Volunteer: ${volunteerName} (Role: ${volunteerRole})
    - Energy Style: ${energyStyle}
    - Prior Experience: ${experienceLevel}
    - Matched Child: ${assignedChild}

    This guide is designed to reduce volunteer performance anxiety and ensure they companion their matched special needs child safely and effectively.
    Provide exactly 3 scannable bullet points formatted in clean Markdown. Each bullet point must be heartwarming, practical, and highly specific to their matching parameters.
    
    Return a JSON object containing:
    1. "plan": the 3-bullet guide text in Markdown.`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            plan: { type: "STRING" }
          },
          required: ["plan"]
        }
      }
    });

    const result = JSON.parse(response.text.trim());
    return res.json({
      plan: result.plan,
      matchedChild: assignedChild,
      matchedPlayer: assignedChild,
      isDemo: false
    });
  } catch (error: any) {
    console.error("Gemini Game Plan Error:", error);
    const mockPlan = `1. **Establish a Quiet connection first**: ${assignedChild.split("(")[0].trim()} can be shy initially. Squat down to eye level, smile, and offer a soft high-five to establish trust before the event starts.
2. **Cheer with Quiet Gestures**: Since they are sensitive to sudden loud noises, use big, silent "jazz hands" or double thumbs-up when they achieve a milestone, instead of shouting.
3. **Patience & Focus**: Keep your companion close. If they get distracted, gently say, "Look over here! Let's get ready!" to guide their focus back.`;
    return res.json({
      plan: mockPlan,
      matchedChild: assignedChild,
      matchedPlayer: assignedChild,
      isDemo: true,
      error: error.message
    });
  }
});

// Real/simulated SMS and Email dispatcher
app.post("/api/outreach/send", async (req, res) => {
  const { volunteerId, volunteerName, email, phone, channel, subject, body } = req.body;
  console.log(`[Outreach Dispatcher] Initiating transmission to ${volunteerName} via ${channel.toUpperCase()}`);

  if (channel === "email") {
    const smtpHost = process.env.SMTP_HOST;
    const smtpPort = process.env.SMTP_PORT;
    const smtpUser = process.env.SMTP_USER;
    const smtpPass = process.env.SMTP_PASS;

    if (smtpHost && smtpPort) {
      try {
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: Number(smtpPort),
          secure: smtpPort === "465",
          auth: smtpUser && smtpPass ? { user: smtpUser, pass: smtpPass } : undefined,
        });

        const info = await transporter.sendMail({
          from: smtpUser || `"Home Run Hitters" <no-reply@homerunhitters.org>`,
          to: email,
          subject: subject || "Home Run Hitters International Reminder",
          text: body,
        });

        console.log(`[Outreach Dispatcher] Real Email sent successfully! MessageID: ${info.messageId}`);
        return res.json({
          success: true,
          channel: "email",
          messageId: info.messageId,
          details: `Successfully sent real email to ${email} via SMTP server ${smtpHost}.`,
          isReal: true,
        });
      } catch (err: any) {
        console.error(`[Outreach Dispatcher] Real SMTP delivery failed:`, err);
        return res.json({
          success: false,
          channel: "email",
          error: err.message,
          details: `SMTP Server rejected delivery: ${err.message}. Falling back to simulation mode.`,
          isReal: false,
        });
      }
    } else {
      console.log(`[Outreach Dispatcher] SMTP credentials not set. Simulating Email delivery.`);
      return res.json({
        success: true,
        channel: "email",
        messageId: `sim-mail-${Date.now()}`,
        details: `Simulated transmission successful. To route this email through a live inbox, define SMTP_HOST and SMTP_PORT in Settings > Secrets.`,
        isReal: false,
      });
    }
  } else {
    // SMS channel
    const twilioSid = process.env.TWILIO_ACCOUNT_SID;
    const twilioToken = process.env.TWILIO_AUTH_TOKEN;
    const twilioFrom = process.env.TWILIO_FROM_NUMBER;

    if (twilioSid && twilioToken && twilioFrom) {
      try {
        const url = `https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`;
        const headers = new Headers();
        headers.set("Authorization", "Basic " + Buffer.from(`${twilioSid}:${twilioToken}`).toString("base64"));
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const params = new URLSearchParams();
        params.set("From", twilioFrom);
        params.set("To", phone || "");
        params.set("Body", body);

        const twilioRes = await fetch(url, {
          method: "POST",
          headers: headers,
          body: params.toString(),
        });

        const twilioData = await twilioRes.json();
        if (twilioRes.ok) {
          console.log(`[Outreach Dispatcher] Real SMS sent successfully! Twilio SID: ${twilioData.sid}`);
          return res.json({
            success: true,
            channel: "sms",
            messageId: twilioData.sid,
            details: `Successfully sent real SMS to ${phone} via Twilio!`,
            isReal: true,
          });
        } else {
          console.error(`[Outreach Dispatcher] Twilio API error:`, twilioData);
          throw new Error(twilioData.message || "Twilio error");
        }
      } catch (err: any) {
        console.error(`[Outreach Dispatcher] Real Twilio delivery failed:`, err);
        return res.json({
          success: false,
          channel: "sms",
          error: err.message,
          details: `Twilio API rejected delivery: ${err.message}. Falling back to simulation mode.`,
          isReal: false,
        });
      }
    } else {
      console.log(`[Outreach Dispatcher] Twilio credentials not set. Simulating SMS delivery.`);
      return res.json({
        success: true,
        channel: "sms",
        messageId: `sim-sms-${Date.now()}`,
        details: `Simulated transmission successful. To route this SMS via Twilio, define TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN in Settings > Secrets.`,
        isReal: false,
      });
    }
  }
});

// ---------------- VITE MIDDLEWARE SETUP ----------------

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
