import type { GeoLocation } from "../types/database";
import type { Profile } from "../types/profile";
import { DAY_MS } from "./activity";
import { calculateAge, calculateDistance, hasKnownLocation } from "./profile-service";
import { trip } from "./travel";

export type Dealbreaker = NonNullable<Profile["dealbreakers"]>[number];

type Preferences = Pick<Profile, "ageRange" | "maxDistance" | "intent" | "dealbreakers">;
/** Where someone counts as being. Missing when unknown, which never satisfies a strict distance. */
export type Party = Preferences & { age: number; place?: GeoLocation };

function accepts(own: Party, other: Party): boolean {
  return (own.dealbreakers ?? []).every((rule) => {
    switch (rule) {
      case "age": return other.age >= own.ageRange.min && other.age <= own.ageRange.max;
      case "intent": return other.intent === own.intent;
      case "distance": {
        if (!own.place || !other.place) return false;
        const [lonA, latA] = own.place.coordinates;
        const [lonB, latB] = other.place.coordinates;
        return calculateDistance(latA, lonA, latB, lonB, false) <= own.maxDistance;
      }
    }
  });
}

/** Each person's dealbreakers hold for the other. Anything else stays a preference. */
export const meetsDealbreakers = (a: Party, b: Party) => accepts(a, b) && accepts(b, a);

/** Discovery goes by where a trip says they are. */
export function discoveryParty(profile: Profile, now = new Date()): Party {
  const place = trip(profile, now)?.location ?? profile.location;
  return {
    ageRange: profile.ageRange, maxDistance: profile.maxDistance, intent: profile.intent,
    dealbreakers: profile.dealbreakers,
    age: profile.dateOfBirth ? calculateAge(profile.dateOfBirth) : profile.age,
    place: hasKnownLocation(place) ? place : undefined,
  };
}

/** Random calls do not ask for the location, so they use the last one shared, for a week. */
const LAST_PLACE_MS = 7 * DAY_MS;
export function callParty(
  profile: Preferences & Pick<Profile, "dateOfBirth" | "location" | "locationUpdatedAt">, now = new Date(),
): Party {
  const age = +now - (profile.locationUpdatedAt?.getTime() ?? 0);
  return {
    ageRange: profile.ageRange, maxDistance: profile.maxDistance, intent: profile.intent,
    dealbreakers: profile.dealbreakers,
    age: calculateAge(profile.dateOfBirth),
    place: age <= LAST_PLACE_MS && hasKnownLocation(profile.location) ? profile.location : undefined,
  };
}

/** The part a query can check, so that a strict member still gets a full deck.
 * Distance depends on both people and is checked afterwards. */
export function dealbreakerQuery(viewer: Party): object[] {
  const own = viewer.dealbreakers ?? [];
  return [
    { $or: [{ dealbreakers: { $ne: "age" } },
      { "ageRange.min": { $lte: viewer.age }, "ageRange.max": { $gte: viewer.age } }] },
    { $or: [{ dealbreakers: { $ne: "intent" } }, { intent: viewer.intent }] },
    ...(own.includes("age") ? [{ age: { $gte: viewer.ageRange.min, $lte: viewer.ageRange.max } }] : []),
    ...(own.includes("intent") ? [{ intent: viewer.intent }] : []),
  ];
}
