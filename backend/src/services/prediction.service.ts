import Analytics from '../models/analytics.model';
import Link, { ILinkDocument } from '../models/link.model';
import mongoose from 'mongoose';

interface PredictionResult {
  linkId: string;
  predictedClicks: {
    next24Hours: number;
    next7Days: number;
    next30Days: number;
  };
  confidence: number;
  trend: 'growing' | 'stable' | 'declining';
  factors: {
    name: string;
    impact: 'positive' | 'negative' | 'neutral';
    weight: number;
  }[];
  recommendations: string[];
}

/*
 * How clicks are forecast.
 *
 * The history is the number of clicks on each of the last 30 days, or on each full day
 * since the link was created when those are fewer. A day is 24 hours counted back from
 * now, and a day without clicks is in the series with 0 clicks.
 *
 * A straight line is fitted to the series by least squares. Its slope is multiplied by
 * how well the line fits (R squared, from 0 to 1), so steady growth counts in full and
 * one busy day among quiet ones hardly at all. The result is the `change`, in clicks a
 * day gained or lost from one day to the next. The `level` is where that line ends.
 *
 * Nothing is compounded. Each day of a forecast adds half of what the day before added:
 *
 *   day h = level + change * (1/2 + 1/4 + ... + 1/2^h) = level + change * (1 - 1/2^h)
 *
 * so the trend never moves a forecast further from the level than the change of one
 * single day, however long the period. Each day is then multiplied by the factors of the
 * link and by the balance of the days of the week, raised to 0 if it is below, and cut at
 * 1.5 times the best day of the series. This is the bound: a forecast for n days lies
 * between 0 and n * 1.5 * (the most clicks on one day of the series), and a link without
 * clicks is forecast 0.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** The days of history that a forecast is built on */
const WINDOW_DAYS = 30;
/** A link with fewer full days of history is estimated from its total of clicks */
const MIN_DAYS_FOR_FORECAST = 3;
/** Fewer days make neither a trend nor a trending link */
const MIN_DAYS_FOR_TREND = 7;
/** What each day of a forecast keeps of the change that the day before added */
const TREND_DAMPING = 0.5;
/** No day is forecast above this many times the best day of the series */
const MAX_DAILY_FACTOR = 1.5;

interface TrendLine {
  /** Clicks on an average day of the series */
  mean: number;
  /** Clicks a day gained (or lost, when negative) from one day to the next */
  change: number;
  /** Clicks a day at the end of the series */
  level: number;
}

class PredictionService {
  /**
   * Predict future clicks for a link using historical data analysis
   */
  async predictClicks(linkId: string, userId: string): Promise<PredictionResult | null> {
    // Verify link ownership. The password is not loaded by default, and the
    // "Password protected" factor needs to know whether there is one.
    const link = await Link.findOne({ _id: linkId, userId }).select('+password');
    if (!link) {
      return null;
    }

    const now = Date.now();
    const days = this.getDaysOfHistory(link, now);
    if (days < MIN_DAYS_FOR_FORECAST) {
      // Not enough history for a forecast
      return this.createBasicPrediction(link, now);
    }

    // Calculate metrics
    const dailyClicks = await this.getDailyClicks(link, days, now);
    const trendLine = this.fitTrendLine(dailyClicks);
    const trend = this.calculateTrend(dailyClicks, trendLine);
    const factors = this.analyzeImpactFactors(link, dailyClicks, now);

    // Predict future clicks
    const predictions = this.calculatePredictions(dailyClicks, trendLine, factors);

    // Calculate confidence score
    const confidence = this.calculateConfidence(dailyClicks);

    // Generate recommendations
    const recommendations = this.generateRecommendations(trend, factors, link);

    return {
      linkId,
      predictedClicks: predictions,
      confidence,
      trend,
      factors,
      recommendations,
    };
  }

  /**
   * The days of history of a link inside the window: its full days, 30 at most.
   * The first, incomplete day of a link is not one of them.
   */
  private getDaysOfHistory(link: ILinkDocument, now: number): number {
    return Math.min(WINDOW_DAYS, Math.max(0, Math.floor(this.getLinkAgeInDays(link, now))));
  }

  /**
   * The clicks on each of the last `days` days, oldest day first. Every day of the period
   * is in the series: a day without clicks has 0.
   */
  private async getDailyClicks(link: ILinkDocument, days: number, now: number): Promise<number[]> {
    const end = new Date(now);
    const start = new Date(now - days * DAY_MS);

    const clicksByDaysAgo: { _id: number; clicks: number }[] = await Analytics.aggregate([
      {
        $match: {
          linkId: link._id,
          timestamp: { $gt: start, $lte: end },
        },
      },
      {
        $group: {
          // Full days between the click and now: 0 for the last 24 hours
          _id: { $floor: { $divide: [{ $subtract: [end, '$timestamp'] }, DAY_MS] } },
          clicks: { $sum: 1 },
        },
      },
    ]);

    const dailyClicks = new Array<number>(days).fill(0);
    for (const { _id: daysAgo, clicks } of clicksByDaysAgo) {
      dailyClicks[days - 1 - daysAgo] = clicks;
    }
    return dailyClicks;
  }

  /**
   * Fit a straight line to a series of three days or more, and weigh its slope by how
   * well it fits (see "How clicks are forecast").
   */
  private fitTrendLine(dailyClicks: number[]): TrendLine {
    const days = dailyClicks.length;
    const mean = dailyClicks.reduce((sum, clicks) => sum + clicks, 0) / days;
    const middle = (days - 1) / 2;

    let sxy = 0;
    let syy = 0;
    dailyClicks.forEach((clicks, day) => {
      sxy += (day - middle) * clicks;
      syy += (clicks - mean) ** 2;
    });
    const sxx = (days * (days * days - 1)) / 12;

    // The same clicks on every day (none, for instance) have no slope to weigh
    const fit = syy > 0 ? Math.min(1, (sxy * sxy) / (sxx * syy)) : 0;
    const change = (sxy / sxx) * fit;

    return { mean, change, level: mean + change * middle };
  }

  /**
   * The daily growth rate: the change from one day to the next as a share of the clicks
   * on an average day (0.05 is 5 % a day). A series without clicks does not grow.
   */
  private calculateGrowthRate(trendLine: TrendLine): number {
    return trendLine.mean > 0 ? trendLine.change / trendLine.mean : 0;
  }

  /**
   * Calculate trend direction
   */
  private calculateTrend(
    dailyClicks: number[],
    trendLine: TrendLine
  ): 'growing' | 'stable' | 'declining' {
    const days = dailyClicks.length;
    if (days < MIN_DAYS_FOR_TREND) return 'stable';

    // What the line gains over half of the series, in percent of an average day
    const changePercent = this.calculateGrowthRate(trendLine) * (days / 2) * 100;

    if (changePercent > 10) return 'growing';
    if (changePercent < -10) return 'declining';
    return 'stable';
  }

  /**
   * Balance the days of the week: the clicks of a week that has each of its days once,
   * compared with seven average days of the series. It is 1 when the series has every
   * day of the week equally often. When it has not, the average day counts the days of
   * the week that occur once more than the others for too much.
   */
  private calculateWeekBalance(dailyClicks: number[], mean: number): number {
    if (mean === 0) return 1;

    const weekdays = new Map<number, { sum: number; count: number }>();
    dailyClicks.forEach((clicks, day) => {
      const weekday = weekdays.get(day % 7) ?? { sum: 0, count: 0 };
      weekday.sum += clicks;
      weekday.count += 1;
      weekdays.set(day % 7, weekday);
    });

    let averages = 0;
    weekdays.forEach(({ sum, count }) => {
      averages += sum / count;
    });

    return averages / weekdays.size / mean;
  }

  /**
   * Analyze impact factors
   */
  private analyzeImpactFactors(
    link: ILinkDocument,
    dailyClicks: number[],
    now: number
  ): PredictionResult['factors'] {
    const factors: PredictionResult['factors'] = [];

    // Age factor
    const ageInDays = this.getLinkAgeInDays(link, now);
    if (ageInDays < 7) {
      factors.push({
        name: 'New link',
        impact: 'positive',
        weight: 0.2,
      });
    } else if (ageInDays > 90) {
      factors.push({
        name: 'Mature link',
        impact: 'neutral',
        weight: 0.05,
      });
    }

    // Custom slug factor
    if (link.slug.length > 10) {
      factors.push({
        name: 'Custom branded slug',
        impact: 'positive',
        weight: 0.1,
      });
    }

    // Password protection factor
    if (link.password) {
      factors.push({
        name: 'Password protected',
        impact: 'negative',
        weight: -0.15,
      });
    }

    // Expiration factor
    if (link.expiresAt) {
      const daysUntilExpiry = (new Date(link.expiresAt).getTime() - now) / DAY_MS;
      if (daysUntilExpiry < 7) {
        factors.push({
          name: 'Expiring soon',
          impact: 'negative',
          weight: -0.1,
        });
      }
    }

    // Recent activity factor: a week of history or more, and no click in the last week
    if (dailyClicks.length >= 7 && dailyClicks.slice(-7).every(clicks => clicks === 0)) {
      factors.push({
        name: 'Low recent activity',
        impact: 'negative',
        weight: -0.2,
      });
    }

    return factors;
  }

  /**
   * Calculate predictions based on all factors (see "How clicks are forecast")
   */
  private calculatePredictions(
    dailyClicks: number[],
    trendLine: TrendLine,
    impactFactors: PredictionResult['factors']
  ): PredictionResult['predictedClicks'] {
    // Calculate total impact factor adjustment
    const impactAdjustment = 1 + impactFactors.reduce((acc, f) => acc + f.weight, 0);
    const weekBalance = this.calculateWeekBalance(dailyClicks, trendLine.mean);
    const dailyLimit = MAX_DAILY_FACTOR * Math.max(...dailyClicks);

    const forecast = (days: number): number => {
      let total = 0;
      let step = trendLine.change;
      let clicks = trendLine.level;
      for (let day = 1; day <= days; day++) {
        // Each day adds less than the day before, so the steps add up to a limit
        step *= TREND_DAMPING;
        clicks += step;
        total += Math.min(dailyLimit, Math.max(0, clicks * impactAdjustment * weekBalance));
      }
      // Rounding does not lift a forecast over the limit either
      return Math.min(Math.round(total), Math.floor(days * dailyLimit));
    };

    return {
      next24Hours: forecast(1),
      next7Days: forecast(7),
      next30Days: forecast(30),
    };
  }

  /**
   * Calculate confidence score
   */
  private calculateConfidence(dailyClicks: number[]): number {
    const days = dailyClicks.length;

    // Base confidence on data availability
    let confidence = (days / WINDOW_DAYS) * 0.5;

    // Adjust based on data consistency. Days without any click do not vary.
    const mean = dailyClicks.reduce((acc, clicks) => acc + clicks, 0) / days;
    const variance = dailyClicks.reduce((acc, clicks) => acc + Math.pow(clicks - mean, 2), 0) / days;
    const coefficientOfVariation = mean > 0 ? Math.sqrt(variance) / mean : 0;

    // Lower variance = higher confidence
    confidence += (1 - Math.min(coefficientOfVariation, 1)) * 0.3;

    // Cap between 0.1 and 0.95
    return Math.min(Math.max(confidence, 0.1), 0.95);
  }

  /**
   * Generate recommendations based on analysis
   */
  private generateRecommendations(
    trend: string,
    factors: PredictionResult['factors'],
    link: ILinkDocument
  ): string[] {
    const recommendations: string[] = [];

    if (trend === 'declining') {
      recommendations.push('Consider sharing your link on social media to boost traffic');
      recommendations.push('Update your link title and description to make it more engaging');
    }

    if (trend === 'growing') {
      recommendations.push('Great job! Your link is gaining traction. Consider creating similar content');
    }

    const hasNegativeFactors = factors.some(f => f.impact === 'negative');
    if (hasNegativeFactors) {
      const negativeFactors = factors.filter(f => f.impact === 'negative');
      negativeFactors.forEach(f => {
        if (f.name === 'Password protected') {
          recommendations.push('Consider removing password protection to increase accessibility');
        }
        if (f.name === 'Low recent activity') {
          recommendations.push('Your link has been inactive. Try promoting it again');
        }
        if (f.name === 'Expiring soon') {
          recommendations.push('Extend the expiration date to continue tracking clicks');
        }
      });
    }

    if (!link.title || !link.description) {
      recommendations.push('Add a title and description to improve link preview');
    }

    if (link.tags.length === 0) {
      recommendations.push('Add tags to organize your link and improve tracking');
    }

    return recommendations.slice(0, 5); // Return max 5 recommendations
  }

  /**
   * Create basic prediction for links with insufficient data: the clicks the link has
   * had per day of its life so far. A link without clicks is predicted none.
   */
  private createBasicPrediction(link: ILinkDocument, now: number): PredictionResult {
    const baseEstimate = Math.ceil(link.clicks / Math.max(1, this.getLinkAgeInDays(link, now)));

    return {
      linkId: String(link._id),
      predictedClicks: {
        next24Hours: baseEstimate,
        next7Days: baseEstimate * 7,
        next30Days: baseEstimate * 30,
      },
      confidence: 0.15,
      trend: 'stable',
      factors: [
        {
          name: 'Insufficient data',
          impact: 'neutral',
          weight: 0,
        },
      ],
      recommendations: [
        'Continue using this link to gather more data for accurate predictions',
        'Share your link to start collecting click data',
      ],
    };
  }

  /**
   * Get link age in days. A link that was stored without a creation date has the one
   * that its ID was generated at.
   */
  private getLinkAgeInDays(link: ILinkDocument, now: number): number {
    const createdAt = link.createdAt ?? (link._id as mongoose.Types.ObjectId).getTimestamp();
    return (now - new Date(createdAt).getTime()) / DAY_MS;
  }

  /**
   * Get predictions for multiple links
   */
  async predictMultipleLinks(
    linkIds: string[],
    userId: string
  ): Promise<Map<string, PredictionResult>> {
    const results = new Map<string, PredictionResult>();

    await Promise.all(
      linkIds.map(async linkId => {
        const prediction = await this.predictClicks(linkId, userId);
        if (prediction) {
          results.set(linkId, prediction);
        }
      })
    );

    return results;
  }

  /**
   * Get trending links based on growth rate: the links with a week of history or more
   * whose clicks rise over the series, by the same figure that the forecast is built on.
   */
  async getTrendingLinks(userId: string, limit: number = 10): Promise<{ linkId: string; growthRate: number }[]> {
    const links = await Link.find({ userId, isActive: true }).limit(100);
    const trendingData: { linkId: string; growthRate: number }[] = [];

    const now = Date.now();
    for (const link of links) {
      const days = this.getDaysOfHistory(link, now);
      if (days >= MIN_DAYS_FOR_TREND) {
        const dailyClicks = await this.getDailyClicks(link, days, now);
        const growthRate = this.calculateGrowthRate(this.fitTrendLine(dailyClicks));
        if (growthRate > 0) {
          trendingData.push({ linkId: String(link._id), growthRate });
        }
      }
    }

    return trendingData
      .sort((a, b) => b.growthRate - a.growthRate)
      .slice(0, limit);
  }
}

export const predictionService = new PredictionService();
