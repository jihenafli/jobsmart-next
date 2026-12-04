const axios = require('axios');
const Groq  = require('groq-sdk');
const groq  = new Groq({ apiKey: process.env.GROQ_API_KEY });
const MODEL = 'openai/gpt-oss-20b';

function clean(t) { return t.replace(/```json/g,'').replace(/```/g,'').trim(); }

const COUNTRY_QUERY = {
  TN: 'Tunisia', FR: 'France', MA: 'Morocco',
  DE: 'Germany', CA: 'Canada', OTHER: 'Remote',
};

class HunterAgent {
  // Chercher les vraies offres via JSearch API
  async search(jobTitles, countryCode, cvAnalysis) {
    console.log(`🤖 Hunter Agent: recherche ${jobTitles.join(', ')} en ${countryCode}`);
    if (!process.env.JSEARCH_API_KEY) {
      console.error('❌ JSEARCH_API_KEY manquante');
      return [];
    }

    const location = COUNTRY_QUERY[countryCode] || 'Non précisé';
    const allJobs  = [];

    for (const title of jobTitles.slice(0, 2)) {
      const shortTitle = title.length > 40 ? title.split(' ').slice(0, 4).join(' ') : title;
      try {
        const res = await axios.get('https://jsearch.p.rapidapi.com/search', {
          params: { query: `${shortTitle} in ${location}`, page: '1', num_pages: '1', date_posted: 'month' },
          headers: { 'x-rapidapi-host': 'jsearch.p.rapidapi.com', 'x-rapidapi-key': process.env.JSEARCH_API_KEY },
          timeout: 15000,
        });

        const jobs = (res.data?.data || []).map(j => {
          const city = j.job_city || '';
          const country = j.job_country || '';
          const workMode = require('./workMode').classifyWorkMode({
            jobIsRemote: j.job_is_remote === true,
            locationText: `${city} ${country}`,
            hybridText: `${j.job_title || ''} ${city}`,
          });
          const loc = require('./workMode').computeLocation({
            workMode, city, country,
          });
          return {
            title:        j.job_title || '',
            company:      j.employer_name || '',
            location:     loc,
            salary:       this._formatSalary(j, countryCode),
            url:          j.job_apply_link || j.job_google_link || '',
            description:  (j.job_description || '').slice(0, 500),
            platform:     j.job_publisher || 'Indeed',
            companyEmail: null,
            companyEmailVerified: false,
            jobId:        j.job_id || '',
            postedAt:     j.job_posted_at_datetime_utc || '',
            isRemote:     workMode === 'remote',
            workMode,
            providerIsRemote: j.job_is_remote === true,
            applyLink:    j.job_apply_link || '',
          };
        });

        allJobs.push(...jobs);
        console.log(`✅ Hunter Agent: ${jobs.length} offres pour "${shortTitle}"`);
        await new Promise(r => setTimeout(r, 500));
      } catch (err) {
        console.error(`❌ Hunter Agent erreur "${shortTitle}": ${err.message}`);
      }
    }

    // P1: deterministic relevance filtering (skills / seniority / unrelated roles).
    // Keeps the public response shape unchanged; only removes irrelevant jobs.
    const { filterJobs } = require('./jobFilter');
    const { accepted, rejected } = filterJobs(allJobs, cvAnalysis || {});
    if (rejected.length) {
      console.log(`🧹 Hunter Agent: ${rejected.length} offres filtrées (non pertinentes)`);
      for (const r of rejected.slice(0, 5)) {
        console.log(`   • rejet: "${r.title}" @ ${r.company} — ${r.reason}`);
      }
    }

    // P3: deduplication robuste (ID, URL canonique, ou titre+entreprise+lieu+remote).
    const { dedupeJobs } = require('./dedupe');
    return dedupeJobs(accepted);
  }

  // Calculer score de compatibilité (P2: hybride déterministe + IA).
  // Poids: 60% déterministe (fiable, reproductible) + 40% IA (nuance).
  // L'IA n'est acceptée que si score numérique valide dans [0,100]; sinon on
  // retombe sur le score déterministe. Aucun score IA fabriqué en cas d'échec.
  async scoreMatch(cvAnalysis, job) {
    const { scoreMatchDeterministic, clamp } = require('./matchScore');
    const det = scoreMatchDeterministic(cvAnalysis, job);

    let aiScore = null;
    let aiReasons = [];
    let aiMissing = [];
    try {
      const res = await groq.chat.completions.create({
        model: MODEL, temperature: 0.1, max_tokens: 300,
        messages: [{ role: 'user', content: `Score de compatibilité CV/offre. JSON uniquement.

Profil: ${cvAnalysis.skills?.slice(0,8).join(',')} | ${cvAnalysis.experience} | ${cvAnalysis.education}
Offre: ${job.title} - ${job.description?.slice(0,300)}

JSON: {"score":85,"reasons":["raison"],"missing":["manque"]}` }],
      }, { timeout: 15000 });
      const parsed = JSON.parse(clean(res.choices[0].message.content));
      const s = parsed && parsed.score;
      if (typeof s === 'number' && isFinite(s) && s >= 0 && s <= 100) {
        aiScore = s;
        aiReasons = Array.isArray(parsed.reasons) ? parsed.reasons : [];
        aiMissing = Array.isArray(parsed.missing) ? parsed.missing : [];
      } else {
        console.warn(`⚠️ scoreMatch: score IA invalide (${JSON.stringify(s)}), fallback déterministe`);
      }
    } catch (e) {
      console.warn(`⚠️ scoreMatch: échec IA (${e.message}), fallback déterministe`);
    }

    const finalScore = aiScore === null ? det.score : clamp(0.6 * det.score + 0.4 * aiScore);
    return {
      score: finalScore,
      deterministicScore: det.score,
      aiScore,
      reasons: aiReasons,
      missing: aiMissing,
      breakdown: det.breakdown,
      matchedSkills: det.matchedSkills,
      missingRequiredSkills: det.missingRequiredSkills,
      matchedPreferredSkills: det.matchedPreferredSkills,
      experienceAssessment: det.experienceAssessment,
      educationAssessment: det.educationAssessment,
      locationAssessment: det.locationAssessment,
      languageAssessment: det.languageAssessment,
      strengths: det.strengths,
      gaps: det.gaps,
      recommendation: det.recommendation,
    };
  }

  // Trouver email entreprise
  async findEmail(companyName) {
    try {
      const res = await groq.chat.completions.create({
        model: MODEL, temperature: 0.1, max_tokens: 100,
        messages: [{ role: 'user', content: `Email RH pour: ${companyName}. JSON: {"email":"rh@company.com"}` }],
      });
      return JSON.parse(clean(res.choices[0].message.content)).email;
    } catch {
      const d = companyName.toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,15);
      return `recrutement@${d}.com`;
    }
  }

  _formatSalary(job, code) {
    const cur = { TN:'DT', FR:'€', MA:'MAD', DE:'€', CA:'CAD', OTHER:'€' }[code] || '€';
    const per = { TN:'/mois', MA:'/mois' }[code] || '/an';
    if (job.job_min_salary && job.job_max_salary) {
      return `${Math.round(job.job_min_salary).toLocaleString()} - ${Math.round(job.job_max_salary).toLocaleString()} ${cur}${per}`;
    }
    return 'Selon profil';
  }
}

module.exports = new HunterAgent();
