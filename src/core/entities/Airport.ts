import { Coordinate } from "../valueObjects";
import { Runway } from "./Runway";

export class Airport {
    minimumSectorAltitudeFeet?: number
    name?: string        // Airport commercial name
    icao?: string        // Airport ICAO code
    // Airport Center 
    coordinate?: Coordinate
    // Runways data
    runways?: Runway[]
}