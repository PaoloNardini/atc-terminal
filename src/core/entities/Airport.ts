import { Coordinate } from "../valueObjects";
import { Runway } from "./Runway";

export class Airport {
    transitionAltitudeFeet?: number
    transitionLevelFeet?: number
    communications?: { type: string; callsign: string; frequency?: number }[]
    minimumSectorAltitudeFeet?: number
    name?: string        // Airport commercial name
    icao?: string        // Airport ICAO code
    // Airport Center 
    coordinate?: Coordinate
    // Runways data
    runways?: Runway[]
}