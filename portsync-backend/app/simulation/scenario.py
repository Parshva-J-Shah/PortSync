"""Deterministic seeded scenario matching src/simulation/scenario.ts."""

from __future__ import annotations

from dataclasses import dataclass

from app.schemas.entities import (
    Berth,
    Container,
    ContainerTimeline,
    Crane,
    Driver,
    Ship,
    ShipDecks,
    Train,
    TrainCar,
    Truck,
    Warehouse,
)
from app.simulation.layout import BERTH_X
from app.simulation.rng import int_range, js_round, js_to_fixed, mulberry32, pick, rng_range

SCENARIO_SEED = 20260214

OWNERS = ("MSKU", "MSCU", "CMAU", "HLXU", "TGHU", "TCNU", "OOLU")
ISO_TYPES = ("22G1", "42G1", "45R1", "22R1", "45G1")
YARD_BAYS = ("YA-01", "YB-04", "YC-02", "YD-03", "YE-07", "R-02", "R-05")

DRIVER_NAMES = (
    "R. Mehta",
    "A. Nayak",
    "S. Patra",
    "K. Das",
    "M. Rao",
    "P. Behera",
    "J. Fernandes",
    "V. Kumar",
    "D. Sahu",
    "T. Mishra",
    "H. Sheikh",
    "N. Prasad",
)

DRIVER_TASKS = (
    "Quay transfer loop",
    "Yard consolidation",
    "Reefer plug-in run",
    "Gate outbound",
    "Rail buffer transfer",
    "Quay transfer loop",
    "Unassigned — absent",
    "Warehouse put-away",
    "Empty repositioning",
    "Hazardous cargo run",
    "On break",
    "Rail loading",
)

TRUCK_JOBS = (
    "Berth 1 → Yard A",
    "Yard B → Warehouse 01",
    "Rail buffer → Yard E",
    "Gate in → Berth 3",
    "Yard C → Gate out",
    "Reefer run → Yard D",
    "Idle at staging",
    "Berth 3 → Yard C",
    "Berth 2 → Yard B",
    "Warehouse 02 → Rail",
    "Gate out → Yard A",
    "Workshop — scheduled service",
)


@dataclass
class ScenarioBundle:
    ships: list[Ship]
    berths: list[Berth]
    cranes: list[Crane]
    trucks: list[Truck]
    drivers: list[Driver]
    containers: list[Container]
    warehouses: list[Warehouse]
    train: Train


def _build_ships() -> list[Ship]:
    return [
        Ship(
            id="SH-1042",
            name="MV Kalinga Horizon",
            imo="IMO 9432117",
            voyage="V. 214 E",
            flag="India",
            berth_id="B1",
            priority="High",
            cargo_teu=1840,
            loa=168,
            loa_max_draft_m=12.4,
            approach_start=-420,
            berthed_at=-30,
            loading_start=2,
            completion_at=132,
            departed_at=150,
            status="Loading",
            delayed=False,
            delay_min=0,
            livery="#1f4f68",
            decks=ShipDecks(rows=6, tiers=4),
        ),
        Ship(
            id="SH-1043",
            name="MV Digha Trader",
            imo="IMO 9578204",
            voyage="V. 088 W",
            flag="Panama",
            berth_id="B3",
            priority="Standard",
            cargo_teu=2120,
            loa=182,
            loa_max_draft_m=13.1,
            approach_start=-380,
            berthed_at=-22,
            loading_start=9,
            completion_at=168,
            departed_at=186,
            status="Loading",
            delayed=False,
            delay_min=0,
            livery="#1c3f57",
            decks=ShipDecks(rows=7, tiers=4),
        ),
        Ship(
            id="SH-1044",
            name="MV Bay Crest",
            imo="IMO 9661882",
            voyage="V. 311 S",
            flag="Singapore",
            berth_id="B2",
            priority="High",
            cargo_teu=1650,
            loa=154,
            loa_max_draft_m=11.8,
            approach_start=-150,
            berthed_at=34,
            loading_start=62,
            completion_at=214,
            departed_at=232,
            status="Approaching",
            delayed=False,
            delay_min=0,
            livery="#235a72",
            decks=ShipDecks(rows=5, tiers=4),
        ),
        Ship(
            id="SH-1045",
            name="MV Sundarban Queen",
            imo="IMO 9388910",
            voyage="V. 145 N",
            flag="Liberia",
            berth_id="B4",
            priority="Critical",
            cargo_teu=2400,
            loa=196,
            loa_max_draft_m=14.2,
            approach_start=52,
            berthed_at=118,
            loading_start=148,
            completion_at=306,
            departed_at=324,
            status="Scheduled",
            delayed=False,
            delay_min=0,
            livery="#1a445c",
            decks=ShipDecks(rows=8, tiers=4),
        ),
        Ship(
            id="SH-1039",
            name="MV Coral Venture",
            imo="IMO 9287411",
            voyage="V. 077 E",
            flag="Marshall Is.",
            berth_id="B2",
            priority="Standard",
            cargo_teu=980,
            loa=142,
            loa_max_draft_m=10.6,
            approach_start=-760,
            berthed_at=-600,
            loading_start=-560,
            completion_at=-186,
            departed_at=-168,
            status="Completed",
            delayed=False,
            delay_min=0,
            livery="#2a6076",
            decks=ShipDecks(rows=4, tiers=3),
        ),
        Ship(
            id="SH-1046",
            name="MV Malacca Star",
            imo="IMO 9705321",
            voyage="V. 402 E",
            flag="Malaysia",
            berth_id="B1",
            priority="Critical",
            cargo_teu=2260,
            loa=190,
            loa_max_draft_m=13.8,
            approach_start=140,
            hold_at=196,
            resume_at=232,
            berthed_at=248,
            loading_start=276,
            completion_at=420,
            departed_at=438,
            status="Scheduled",
            delayed=True,
            delay_min=45,
            livery="#1d4a63",
            decks=ShipDecks(rows=7, tiers=5),
        ),
        Ship(
            id="SH-1047",
            name="MV Tanjung Pioneer",
            imo="IMO 9542108",
            voyage="V. 219 W",
            flag="India",
            berth_id="B3",
            priority="Standard",
            cargo_teu=1740,
            loa=176,
            loa_max_draft_m=12.9,
            approach_start=236,
            berthed_at=300,
            loading_start=330,
            completion_at=470,
            departed_at=488,
            status="Scheduled",
            delayed=False,
            delay_min=0,
            livery="#224f66",
            decks=ShipDecks(rows=6, tiers=4),
        ),
        Ship(
            id="SH-1048",
            name="MV Atlantic Meridian",
            imo="IMO 9811903",
            voyage="V. 512 S",
            flag="Greece",
            berth_id="B4",
            priority="High",
            cargo_teu=1980,
            loa=186,
            loa_max_draft_m=13.4,
            approach_start=392,
            berthed_at=452,
            loading_start=480,
            completion_at=620,
            departed_at=638,
            status="Scheduled",
            delayed=False,
            delay_min=0,
            livery="#1b465e",
            decks=ShipDecks(rows=7, tiers=4),
        ),
    ]


def _build_berths() -> list[Berth]:
    return [
        Berth(
            id="B1",
            name="Berth 1 · West Quay",
            code="B-01",
            x=BERTH_X["B1"],
            length_m=300,
            depth_m=15.5,
            max_draft_m=14.5,
            crane_ids=["C-01", "C-02"],
            status="Occupied",
            vessel_id="SH-1042",
            note="Deep-water berth, twin STS gantry pair",
        ),
        Berth(
            id="B2",
            name="Berth 2 · Central",
            code="B-02",
            x=BERTH_X["B2"],
            length_m=280,
            depth_m=14.2,
            max_draft_m=13.6,
            crane_ids=["C-03", "C-04"],
            status="Available",
            vessel_id=None,
            note="Short-turnaround feeder berth",
        ),
        Berth(
            id="B3",
            name="Berth 3 · East Quay",
            code="B-03",
            x=BERTH_X["B3"],
            length_m=320,
            depth_m=15.0,
            max_draft_m=14.0,
            crane_ids=["C-05", "C-06"],
            status="Occupied",
            vessel_id="SH-1043",
            note="Reefer-capable, dual gantry",
        ),
        Berth(
            id="B4",
            name="Berth 4 · Outer",
            code="B-04",
            x=BERTH_X["B4"],
            length_m=340,
            depth_m=16.4,
            max_draft_m=15.2,
            crane_ids=["C-07", "C-08"],
            status="Available",
            vessel_id=None,
            note="ULCV capable — one gantry currently failed",
        ),
    ]


def _build_cranes() -> list[Crane]:
    specs = [
        ("C-01", BERTH_X["B1"] - 42, "B1", 94, 86, 0.0, False, False),
        ("C-02", BERTH_X["B1"] + 42, "B1", 88, 79, 0.52, False, False),
        ("C-03", BERTH_X["B2"] - 42, "B2", 97, 12, 0.24, False, False),
        ("C-04", BERTH_X["B2"] + 42, "B2", 91, 9, 0.71, False, False),
        ("C-05", BERTH_X["B3"] - 42, "B3", 82, 74, 0.36, False, False),
        ("C-06", BERTH_X["B3"] + 42, "B3", 61, 0, 0.12, True, False),
        ("C-07", BERTH_X["B4"] - 42, "B4", 79, 4, 0.6, False, False),
        ("C-08", BERTH_X["B4"] + 42, "B4", 34, 0, 0.9, False, True),
    ]
    last_services = ("12 Nov", "03 Nov", "21 Nov", "28 Oct", "09 Nov", "17 Nov", "30 Oct", "02 Oct")
    moves_today = (412, 388, 96, 74, 355, 0, 51, 0)

    cranes: list[Crane] = []
    for i, (cid, x, berth_id, health, util, offset, maint, failed) in enumerate(specs):
        status = "Failed" if failed else "Maintenance" if maint else "Working" if i < 4 else "Idle"
        cranes.append(
            Crane(
                id=cid,
                berth_id=berth_id,
                x=x,
                kind="Ship-to-Shore Gantry",
                status=status,
                health=health,
                utilization=util,
                maintenance=maint,
                failed=failed,
                cycle_offset=offset,
                period=14.0 + (i % 3) * 1.5,
                last_service=last_services[i],
                assigned_ship_id=None,
                moves_today=moves_today[i],
            )
        )
    return cranes


def _build_drivers() -> list[Driver]:
    drivers: list[Driver] = []
    for i, name in enumerate(DRIVER_NAMES):
        status = "Absent" if i == 6 else "Break" if i == 10 else "On Duty"
        shift = (
            "06:00 – 14:00"
            if i % 3 == 0
            else "14:00 – 22:00"
            if i % 3 == 1
            else "22:00 – 06:00"
        )
        hours = js_to_fixed(rng_range(mulberry32(1000 + i), 0.5, 7.4), 1)
        drivers.append(
            Driver(
                id=f"D-{i + 1:02d}",
                name=name,
                status=status,
                assigned_vehicle_id=None if i == 6 else f"V-{i + 1:02d}",
                shift=shift,
                hours_in_shift=hours,
                task=DRIVER_TASKS[i],
            )
        )
    return drivers


def _build_trucks() -> list[Truck]:
    trucks: list[Truck] = []
    for i in range(12):
        rng = mulberry32(2200 + i)
        offset = i / 12.0 + rng_range(rng, -0.02, 0.02)
        if offset < 0:
            offset += 1.0
        fuel = 34 if i == 11 else 18 if i == 8 else js_round(rng_range(rng, 46, 96))
        speed_factor = js_to_fixed(rng_range(rng, 0.86, 1.14), 2)
        odometer_km = js_round(rng_range(rng, 12400, 48600))
        trucks.append(
            Truck(
                id=f"V-{i + 1:02d}",
                plate=f"PSX · TR {11 + i * 7}",
                type="Port Truck" if i % 4 == 0 else "Terminal Tractor",
                driver_id=None if i == 6 else f"D-{i + 1:02d}",
                status="In Transit",
                fuel=fuel,
                maintenance=i == 11,
                offset=offset,
                speed_factor=speed_factor,
                odometer_km=odometer_km,
                current_job=TRUCK_JOBS[i],
            )
        )
    return trucks


def _build_warehouses() -> list[Warehouse]:
    return [
        Warehouse(
            id="WH-01",
            name="Transit Shed A",
            capacity_teu=4200,
            base_occupancy_teu=3186,
            occupancy_teu=3186,
            zones=["A1 · Import", "A2 · Export", "A3 · Bonded"],
            congestion_threshold=85,
        ),
        Warehouse(
            id="WH-02",
            name="Bonded Warehouse B",
            capacity_teu=2400,
            base_occupancy_teu=1812,
            occupancy_teu=1812,
            zones=["B1 · Customs", "B2 · Strip-out"],
            congestion_threshold=85,
        ),
        Warehouse(
            id="WH-03",
            name="Reefer Yard C",
            capacity_teu=1800,
            base_occupancy_teu=1692,
            occupancy_teu=1692,
            zones=["C1 · Reefer plugs", "C2 · Cold chain"],
            congestion_threshold=85,
        ),
    ]


def build_containers(ships: list[Ship], seed: int = SCENARIO_SEED) -> list[Container]:
    rng = mulberry32(seed)
    active_ships = [s for s in ships if s.id != "SH-1039"]
    containers: list[Container] = []
    for i in range(48):
        ship = active_ships[i % len(active_ships)]
        owner = pick(rng, OWNERS)
        serial = int_range(rng, 100000, 999999)
        check = int_range(rng, 0, 9)
        base = ship.loading_start
        load_at = base + rng_range(rng, 0, 26)
        yard_at = load_at + rng_range(rng, 26, 58)
        dispatch_at = yard_at + rng_range(rng, 55, 140)
        deliver_at = dispatch_at + rng_range(rng, 40, 120)
        bay = pick(rng, YARD_BAYS)
        booking = f"BK-{int_range(rng, 40000, 99999)}"
        bl = f"BL-{int_range(rng, 200000, 899999)}"
        iso = pick(rng, ISO_TYPES)
        weight_t = js_to_fixed(rng_range(rng, 8, 28), 1)
        priority = "Critical" if i % 9 == 0 else "High" if i % 4 == 0 else "Standard"
        containers.append(
            Container(
                id=f"{owner} {serial}-{check}",
                booking=booking,
                bl=bl,
                iso=iso,
                status="Allocated",
                priority=priority,
                ship_id=ship.id,
                crane_id=None if i % 3 == 0 else f"C-0{1 + (i % 8)}",
                truck_id=f"V-{1 + (i % 12):02d}",
                yard_bay=bay,
                warehouse_id=f"WH-0{1 + (i % 3)}",
                eta=deliver_at,
                delayed=i % 7 == 3,
                weight_t=weight_t,
                timeline=ContainerTimeline(
                    load_at=load_at,
                    yard_at=yard_at,
                    dispatch_at=dispatch_at,
                    deliver_at=deliver_at,
                ),
            )
        )
    return containers


def _build_train() -> Train:
    return Train(
        id="TR-204",
        name="PSX-204 · Coastal Freight",
        status="Loading",
        cars=[
            TrainCar(
                id=f"CAR-{i + 1}",
                container_id=None if i % 4 == 3 else f"CARGO-{1000 + i}",
            )
            for i in range(10)
        ],
        offset=0.0,
        speed_factor=1.0,
    )


def build_scenario(seed: int = SCENARIO_SEED) -> ScenarioBundle:
    """Build a fresh deterministic scenario bundle matching the frontend seed."""
    ships = _build_ships()
    return ScenarioBundle(
        ships=ships,
        berths=_build_berths(),
        cranes=_build_cranes(),
        trucks=_build_trucks(),
        drivers=_build_drivers(),
        containers=build_containers(ships, seed=seed),
        warehouses=_build_warehouses(),
        train=_build_train(),
    )
