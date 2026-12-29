
(() => {
"use strict";

/* =====================================
   TRIPWISE API CONFIGURATION
===================================== */

const API = {
    geo: "https://geocoding-api.open-meteo.com/v1/search",
    weather: "https://api.open-meteo.com/v1/forecast",
    overpass: [
        "https://overpass.private.coffee/api/interpreter",
        "https://overpass-api.de/api/interpreter"
    ],
    rates: "https://api.frankfurter.dev/v1",
    googlePlaces: "/api/google-places"
};

const SCENIC_IMAGE =
"https://images.unsplash.com/photo-1470770841072-f978cf4d019e?auto=format&fit=crop&w=1200&q=85";

const GREENERY_IMAGE =
"https://images.unsplash.com/photo-1448375240586-882707db888b?auto=format&fit=crop&w=1200&q=85";

const $ = selector => document.querySelector(selector);

const state = {
    destination: null,
    places: [],
    searchTimer: null,
    trips: loadTrips()
};


/* =====================================
   COMMON HELPERS
===================================== */

async function fetchJSON(url, options = {}) {
    const response = await fetch(url, options);

    if (!response.ok) {
        throw new Error(`Request failed (${response.status})`);
    }

    return response.json();
}

function showToast(message) {
    const toast = $("#toast");
    if (!toast) return;

    toast.textContent = message;
    toast.classList.add("show");

    clearTimeout(showToast.timer);

    showToast.timer = setTimeout(() => {
        toast.classList.remove("show");
    }, 2600);
}

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    }[char]));
}

function isVillage(place) {
    return (
        ["PPL", "PPLX"].includes(place?.feature_code) &&
        (!place.population || place.population < 20000)
    );
}

function destinationLabel(place) {
    return [
        place.name,
        place.admin1,
        place.country
    ].filter(Boolean).join(", ");
}


/* =====================================
   LOCATION SEARCH
===================================== */

async function searchLocations(query) {
    const url = new URL(API.geo);

    url.search = new URLSearchParams({
        name: query,
        count: "7",
        language: "en",
        format: "json"
    });

    const data = await fetchJSON(url);

    return data.results || [];
}

function renderSuggestions(results) {
    const box = $("#suggestions");

    box.replaceChildren();

    if (!results.length) {
        box.hidden = true;
        return;
    }

    results.forEach(place => {
        const button = document.createElement("button");

        button.type = "button";
        button.className = "suggestion";
        button.setAttribute("role", "option");
        button.textContent = destinationLabel(place);

        button.addEventListener("click", () => {
            $("#destination-input").value = destinationLabel(place);
            box.hidden = true;
            discover(place);
        });

        box.append(button);
    });

    box.hidden = false;
}


/* =====================================
   GOOGLE PLACES IMAGE API
===================================== */

async function getGooglePlaces(destination) {

    const response = await fetch(
        `${API.googlePlaces}?destination=${encodeURIComponent(
            destinationLabel(destination)
        )}`
    );

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.error || "Google Places unavailable");
    }

    return data.places || [];
}


/* =====================================
   OVERPASS API
===================================== */

async function queryOverpass(endpoint, query) {

    const controller = new AbortController();

    const timeout = setTimeout(
        () => controller.abort(),
        14000
    );

    try {
        const response = await fetch(endpoint, {
            method: "POST",
            headers: {
                "Content-Type":
                    "application/x-www-form-urlencoded;charset=UTF-8"
            },
            body: "data=" + encodeURIComponent(query),
            signal: controller.signal
        });

        if (!response.ok) {
            throw new Error(`Overpass ${response.status}`);
        }

        return await response.json();

    } finally {
        clearTimeout(timeout);
    }
}

function normalisePlaces(data, place) {

    const seen = new Set();

    return (data.elements || [])
        .map(item => {

            const tags = item.tags || {};
            const name = tags.name || tags["name:en"];

            if (!name || seen.has(name.toLowerCase())) {
                return null;
            }

            seen.add(name.toLowerCase());

            const category =
                tags.tourism === "museum"
                    ? "Museum"
                    : tags.historic
                        ? "Historic place"
                        : tags.leisure
                            ? "Park & garden"
                            : tags.tourism === "viewpoint"
                                ? "Viewpoint"
                                : "Attraction";

            return {
                id: item.id,
                type: item.type,
                name,
                category,
                lat: item.lat ?? item.center?.lat,
                lon: item.lon ?? item.center?.lon,
                website: tags.website || "",
                description: `A ${category.toLowerCase()} near ${place.name}.`
            };
        })
        .filter(item =>
            item &&
            Number.isFinite(item.lat) &&
            Number.isFinite(item.lon)
        )
        .sort((a, b) =>
            Math.hypot(
                a.lat - place.latitude,
                a.lon - place.longitude
            ) -
            Math.hypot(
                b.lat - place.latitude,
                b.lon - place.longitude
            )
        )
        .slice(0, 12);
}

async function getPlaces(place) {

    const query = `
        [out:json][timeout:20];
        (
            nwr(around:10000,${place.latitude},${place.longitude})
                ["name"]["tourism"~"attraction|museum|viewpoint|artwork"];

            nwr(around:10000,${place.latitude},${place.longitude})
                ["name"]["historic"];

            nwr(around:10000,${place.latitude},${place.longitude})
                ["name"]["leisure"~"park|garden"];
        );
        out center tags;
    `;

    for (const endpoint of API.overpass) {
        try {
            const data = await queryOverpass(endpoint, query);
            const places = normalisePlaces(data, place);

            if (places.length) return places;

        } catch (error) {
            console.warn("Overpass failed:", error);
        }
    }

    throw new Error("Nearby places unavailable");
}


/* =====================================
   WEATHER API
===================================== */

async function getWeather(place) {

    const url = new URL(API.weather);

    url.search = new URLSearchParams({
        latitude: place.latitude,
        longitude: place.longitude,
        current:
            "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m",
        daily:
            "temperature_2m_max,temperature_2m_min,precipitation_probability_max",
        forecast_days: "3",
        timezone: "auto"
    });

    return fetchJSON(url);
}

const weatherText = code =>
    code === 0 ? "Clear sky" :
    [1,2,3].includes(code) ? "Partly cloudy" :
    [45,48].includes(code) ? "Foggy" :
    [51,53,55,56,57].includes(code) ? "Drizzle" :
    [61,63,65,66,67,80,81,82].includes(code) ? "Rain" :
    [71,73,75,77,85,86].includes(code) ? "Snow" :
    [95,96,99].includes(code) ? "Thunderstorm" :
    "Mixed conditions";

function renderWeather(data) {

    const current = data.current;

    $("#weather-content").innerHTML = `
        <div class="weather-main">
            <div class="temperature">
                ${Math.round(current.temperature_2m)}°
            </div>

            <div class="weather-description">
                <strong>${weatherText(current.weather_code)}</strong>
                <br>
                Feels like ${Math.round(current.apparent_temperature)}°C
            </div>
        </div>

        <div class="weather-stats">

            <div class="weather-stat">
                <small>💧 HUMIDITY</small>
                <strong>${current.relative_humidity_2m}%</strong>
            </div>

            <div class="weather-stat">
                <small>💨 WIND SPEED</small>
                <strong>${Math.round(current.wind_speed_10m)} km/h</strong>
            </div>

            <div class="weather-stat">
                <small>🌧️ RAINFALL</small>
                <strong>${current.precipitation} mm</strong>
            </div>

            <div class="weather-stat">
                <small>🌡️ TODAY'S RANGE</small>
                <strong>
                    ${Math.round(data.daily.temperature_2m_min[0])}°
                    –
                    ${Math.round(data.daily.temperature_2m_max[0])}°
                </strong>
            </div>

        </div>
    `;
}


/* =====================================
   DESTINATION DETAILS
===================================== */

function renderDetails(place) {

    $("#destination-details").innerHTML = `
        <div class="detail-row">
            <span>🌍 Country</span>
            <strong>${escapeHTML(place.country || "N/A")}</strong>
        </div>

        <div class="detail-row">
            <span>📍 Region</span>
            <strong>${escapeHTML(place.admin1 || "N/A")}</strong>
        </div>

        <div class="detail-row">
            <span>👥 Population</span>
            <strong>
                ${place.population
                    ? Number(place.population).toLocaleString()
                    : "N/A"}
            </strong>
        </div>

        <div class="detail-row">
            <span>🧭 Coordinates</span>
            <strong>
                ${place.latitude.toFixed(2)},
                ${place.longitude.toFixed(2)}
            </strong>
        </div>

        <div class="detail-row">
            <span>🕒 Time zone</span>
            <strong>${escapeHTML(place.timezone || "N/A")}</strong>
        </div>
    `;
}


/* =====================================
   RENDER GOOGLE ATTRACTIONS
===================================== */

function renderGooglePlaces(places) {

    const grid = $("#places-grid");

    grid.replaceChildren();

    const photos = places.filter(place => place.photoUrl);

    if (!photos.length) return false;

    photos.forEach(place => {

        const card = document.createElement("article");
        card.className = "place-card";

        const wrap = document.createElement("div");
        wrap.className = "place-image-wrap";

        const img = document.createElement("img");
        img.className = "place-image";
        img.src = place.photoUrl;
        img.alt = place.name;
        img.loading = "lazy";

        img.onerror = () => {
            img.onerror = null;
            img.src = SCENIC_IMAGE;
        };

        const tag = document.createElement("span");
        tag.className = "place-category";
        tag.textContent = "Famous Attraction";

        wrap.append(img, tag);

        const body = document.createElement("div");
        body.className = "place-body";

        const title = document.createElement("h3");
        title.textContent = place.name;

        const address = document.createElement("p");
        address.textContent = place.address;

        const links = document.createElement("div");
        links.className = "place-links";

        const map = document.createElement("a");

        map.href =
            "https://www.google.com/maps/search/?api=1&query=" +
            encodeURIComponent(place.name + " " + place.address);

        map.target = "_blank";
        map.rel = "noopener noreferrer";
        map.textContent = "View on Maps ↗";

        links.append(map);

        const attribution = document.createElement("div");
        attribution.className = "place-attribution";

        (place.attributions || []).forEach(author => {

            const authorLink = document.createElement("a");

            authorLink.textContent =
                author.displayName || "Photo contributor";

            if (author.uri) {
                authorLink.href = author.uri;
                authorLink.target = "_blank";
                authorLink.rel = "noopener noreferrer";
            }

            attribution.append(authorLink);
        });

        body.append(title, address, links, attribution);

        card.append(wrap, body);

        grid.append(card);
    });

    return true;
}


/* =====================================
   OVERPASS FALLBACK CARDS
===================================== */

function renderPlaces(places) {

    const grid = $("#places-grid");

    grid.replaceChildren();

    if (!places.length) {
        grid.innerHTML = `
            <div class="empty-state">
                <h3>No attractions found</h3>
            </div>
        `;
        return;
    }

    places.forEach(place => {

        const card = document.createElement("article");
        card.className = "place-card";

        const wrap = document.createElement("div");
        wrap.className = "place-image-wrap";

        const img = document.createElement("img");
        img.className = "place-image";
        img.src = SCENIC_IMAGE;
        img.alt = place.name;
        img.loading = "lazy";

        const tag = document.createElement("span");
        tag.className = "place-category";
        tag.textContent = place.category;

        wrap.append(img, tag);

        const body = document.createElement("div");
        body.className = "place-body";

        const title = document.createElement("h3");
        title.textContent = place.name;

        const description = document.createElement("p");
        description.textContent = place.description;

        const link = document.createElement("a");

        link.href = googleImagesUrl(
            `${place.name} ${state.destination.name}`
        );

        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Find Photos ↗";

        body.append(title, description, link);
        card.append(wrap, body);
        grid.append(card);
    });
}

function googleImagesUrl(query) {
    return "https://www.google.com/search?tbm=isch&q=" +
        encodeURIComponent(query);
}


/* =====================================
   MAIN DESTINATION DISCOVERY
===================================== */

let discoveryRequest = 0;

async function discover(place) {

    const requestId = ++discoveryRequest;

    state.destination = place;
    state.places = [];

    $("#destination-title").textContent = place.name;

    $("#destination-subtitle").textContent =
        destinationLabel(place);

    $("#result-count").textContent = "Loading attractions...";

    $("#places-status").textContent =
        "Finding famous attractions and photographs...";

    $("#places-grid").innerHTML = `
        <div class="empty-state">
            <h3>Exploring ${escapeHTML(place.name)}...</h3>
            <p>Finding famous places to visit.</p>
        </div>
    `;

    renderDetails(place);

    $("#hero-image").src = isVillage(place)
        ? GREENERY_IMAGE
        : SCENIC_IMAGE;

    $("#hero-caption").textContent =
        `Discover ${place.name}`;

    $("#hero-google-images").href = googleImagesUrl(
        `${place.name} ${place.country || ""}`
    );

    const weatherTask = getWeather(place)
        .then(data => {
            if (requestId === discoveryRequest) {
                renderWeather(data);
            }
        })
        .catch(error => {
            console.warn(error);

            if (requestId === discoveryRequest) {
                $("#weather-content").textContent =
                    "Weather unavailable.";
            }
        });

    const attractionsTask = (async () => {

        try {

            const googlePlaces = await getGooglePlaces(place);

            if (requestId !== discoveryRequest) return;

            const displayed = renderGooglePlaces(googlePlaces);

            if (displayed) {
                $("#result-count").textContent =
                    `${googlePlaces.filter(p => p.photoUrl).length} famous places`;

                $("#places-status").textContent =
                    "Photographs powered by Google Places";

                return;
            }

            throw new Error("No Google photographs available");

        } catch (error) {

            console.warn("Google Places:", error);

            try {

                const nearby = await getPlaces(place);

                if (requestId !== discoveryRequest) return;

                state.places = nearby;

                renderPlaces(nearby);

                $("#result-count").textContent =
                    `${nearby.length} nearby places`;

                $("#places-status").textContent =
                    "OpenStreetMap attractions · Google photos unavailable";

            } catch (fallbackError) {

                console.warn(fallbackError);

                if (requestId !== discoveryRequest) return;

                $("#result-count").textContent =
                    "Attractions unavailable";

                $("#places-status").textContent =
                    "Please try again later.";

                $("#places-grid").innerHTML = `
                    <div class="empty-state">
                        <h3>Could not load attractions</h3>
                        <p>Try again or explore Google Maps.</p>
                        <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent("tourist attractions in " + place.name)}"
                           target="_blank"
                           rel="noopener noreferrer">
                           Explore Google Maps ↗
                        </a>
                    </div>
                `;
            }
        }

    })();

    await Promise.all([weatherTask, attractionsTask]);
}


/* =====================================
   TRIP PLANNER
===================================== */

function loadTrips() {
    try {
        return JSON.parse(
            localStorage.getItem("tripwise-trips") || "[]"
        );
    } catch {
        return [];
    }
}

function saveTrips() {
    localStorage.setItem(
        "tripwise-trips",
        JSON.stringify(state.trips)
    );
}

function renderTrips() {

    $("#saved-count").textContent =
        `${state.trips.length} saved`;

    const list = $("#saved-trips");

    list.replaceChildren();

    if (!state.trips.length) {
        list.innerHTML =
            '<div class="empty-small">No trips saved yet.</div>';
        return;
    }

    state.trips.forEach(trip => {

        const row = document.createElement("div");
        row.className = "saved-trip";

        const info = document.createElement("div");

        const name = document.createElement("strong");
        name.textContent = trip.name;

        const details = document.createElement("small");

        details.textContent =
            `${trip.destination} · ${trip.start || "Date not set"}`;

        info.append(name, details);

        const remove = document.createElement("button");

        remove.type = "button";
        remove.textContent = "Remove";

        remove.addEventListener("click", () => {

            state.trips = state.trips.filter(
                item => item.id !== trip.id
            );

            saveTrips();
            renderTrips();
            showToast("Trip removed.");
        });

        row.append(info, remove);
        list.append(row);
    });
}


/* =====================================
   CURRENCY CONVERTER
===================================== */

async function convertCurrency(event) {

    event.preventDefault();

    const amount = Number($("#currency-amount").value);
    const from = $("#currency-from").value;
    const to = $("#currency-to").value;

    if (!Number.isFinite(amount) || amount < 0) {
        return showToast("Enter a valid amount.");
    }

    if (from === to) {
        $("#conversion-result").textContent =
            `${amount} ${from} = ${amount} ${to}`;
        return;
    }

    try {

        const data = await fetchJSON(
            `${API.rates}/latest?amount=${amount}&from=${from}&to=${to}`
        );

        $("#conversion-result").textContent =
            `${amount} ${from} ≈ ${Number(data.rates[to]).toFixed(2)} ${to}`;

    } catch (error) {

        console.error(error);

        $("#conversion-result").textContent =
            "Conversion unavailable.";
    }
}


/* =====================================
   DESTINATION COMPARISON
===================================== */

async function getDestinationWeather(query) {

    const results = await searchLocations(query);

    if (!results.length) {
        throw new Error(`No location found: ${query}`);
    }

    const place = results[0];
    const weather = await getWeather(place);

    return { place, weather };
}

async function compareDestinations(event) {

    event.preventDefault();

    const one = $("#compare-one").value.trim();
    const two = $("#compare-two").value.trim();

    const output = $("#compare-results");

    output.textContent = "Comparing destinations...";

    try {

        const results = await Promise.all([
            getDestinationWeather(one),
            getDestinationWeather(two)
        ]);

        output.innerHTML = results.map(({ place, weather }) => `
            <article class="compare-card">
                <h3>${escapeHTML(destinationLabel(place))}</h3>
                <div class="compare-temp">
                    ${Math.round(weather.current.temperature_2m)}°C
                </div>
                <strong>${weatherText(weather.current.weather_code)}</strong>
                <p>Humidity: ${weather.current.relative_humidity_2m}%</p>
                <p>Wind: ${Math.round(weather.current.wind_speed_10m)} km/h</p>
            </article>
        `).join("");

    } catch (error) {

        console.error(error);

        output.textContent =
            "Unable to compare destinations.";
    }
}


/* =====================================
   INITIALISE APPLICATION
===================================== */

function init() {

    $("#search-form").addEventListener("submit", async event => {

        event.preventDefault();

        const query = $("#destination-input").value.trim();

        if (!query) return;

        $("#suggestions").hidden = true;

        $("#search-button").disabled = true;

        try {

            const results = await searchLocations(query);

            if (!results.length) {
                showToast("Destination not found.");
                return;
            }

            await discover(results[0]);

        } catch (error) {

            console.error(error);
            showToast("Search failed.");

        } finally {

            $("#search-button").disabled = false;

            $("#search-button").innerHTML =
                'Explore <span>→</span>';
        }
    });


    $("#destination-input").addEventListener("input", () => {

        const query = $("#destination-input").value.trim();

        clearTimeout(state.searchTimer);

        if (query.length < 2) {
            $("#suggestions").hidden = true;
            return;
        }

        state.searchTimer = setTimeout(async () => {

            try {
                const results = await searchLocations(query);
                renderSuggestions(results);
            } catch {
                $("#suggestions").hidden = true;
            }

        }, 350);
    });


    document.addEventListener("click", event => {

        if (!event.target.closest(".search-box")) {
            $("#suggestions").hidden = true;
        }
    });


    $("#planner-form").addEventListener("submit", event => {

        event.preventDefault();

        const trip = {
            id: Date.now(),
            name: $("#trip-name").value.trim(),
            destination: $("#trip-destination").value.trim(),
            start: $("#trip-start").value,
            end: $("#trip-end").value,
            budget: $("#trip-budget").value,
            currency: $("#trip-currency").value
        };

        if (
            trip.start &&
            trip.end &&
            trip.end < trip.start
        ) {
            return showToast("Invalid dates.");
        }

        state.trips.unshift(trip);

        saveTrips();
        renderTrips();

        event.target.reset();

        showToast("Trip saved.");
    });


    $("#currency-form").addEventListener(
        "submit",
        convertCurrency
    );


    $("#compare-form").addEventListener(
        "submit",
        compareDestinations
    );


    $("#theme-toggle").addEventListener("click", () => {

        const dark =
            document.documentElement.dataset.theme !== "dark";

        document.documentElement.dataset.theme =
            dark ? "dark" : "light";

        localStorage.setItem(
            "tripwise-theme",
            dark ? "dark" : "light"
        );
    });


    if (
        localStorage.getItem("tripwise-theme") === "dark"
    ) {
        document.documentElement.dataset.theme = "dark";
    }

    renderTrips();
}


/* =====================================
   START APPLICATION
===================================== */

document.addEventListener("DOMContentLoaded", init);

})();
