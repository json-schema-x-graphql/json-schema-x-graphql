const fs = require('fs');
const axios = require('axios');
const { ApolloServer } = require('@apollo/server');
const { startStandaloneServer } = require('@apollo/server/standalone');
const { buildSubgraphSchema } = require('@apollo/subgraph');
const { ApolloGateway, IntrospectAndCompose } = require('@apollo/gateway');
const { gql } = require('graphql-tag');
const {
  DEFAULT_CONVERTER_OPTIONS,
  buildRestBindingsDocument,
  collectEndpointSchemas,
  formatCompiledSdl,
  loadCompiledArtifacts,
  loadEndpointsConfig,
  resolveCompileMode,
} = require('./lib/artifacts.js');
const { RESTOrchestrationEngine } = require('./rest-orchestration-engine.js');

// Recursive utility to map raw REST API response fields to camelCase GraphQL fields,
// resolving local $ref schemas, remapping renames, normalising key formats (handling spaces/hyphens),
// and enforcing type structures dynamically based on the converted JSON Schema.
function mapRestToGraphQL(data, schema, rootSchema = schema) {
  // Fix: Only return null for null/undefined to preserve valid falsy values like 0, false, or ""
  if (data == null) return null;
  
  if (schema && schema.$ref) {
    const refPath = schema.$ref.replace('#/', '').split('/');
    let current = rootSchema;
    for (const segment of refPath) {
      if (!current) break;
      current = current[segment];
    }
    schema = current;
  }
  
  if (Array.isArray(data)) {
    const itemSchema = schema.items;
    return data.map(item => mapRestToGraphQL(item, itemSchema, rootSchema));
  }
  
  if (typeof data !== 'object') {
    return data;
  }
  
  const mapped = {};
  const properties = schema.properties || {};
  
  for (const [restKey, value] of Object.entries(data)) {
    let propSchema = properties[restKey];
    
    // Key normalization: Convert spaces/hyphens to underscores to map fields like "place name" to "place_name"
    const normKey = restKey.replace(/[-\s]+/g, '_');
    if (!propSchema) {
      propSchema = properties[normKey];
    }
    
    if (!propSchema) {
      const foundEntry = Object.entries(properties).find(([k, v]) => 
        k === restKey || 
        k === normKey || 
        v['x-graphql-field-name'] === restKey || 
        v['x-graphql-field-name'] === normKey
      );
      if (foundEntry) {
        propSchema = foundEntry[1];
      }
    }
    
    if (propSchema) {
      if (propSchema.$ref) {
        const refPath = propSchema.$ref.replace('#/', '').split('/');
        let current = rootSchema;
        for (const segment of refPath) {
          if (!current) break;
          current = current[segment];
        }
        propSchema = current;
      }
      
      const gqlKey = propSchema['x-graphql-field-name'] || toCamelCase(restKey);
      if (propSchema.type === 'object') {
        mapped[gqlKey] = mapRestToGraphQL(value, propSchema, rootSchema);
      } else if (propSchema.type === 'array') {
        const subItemsSchema = propSchema.items || {};
        mapped[gqlKey] = (value || []).map(item => mapRestToGraphQL(item, subItemsSchema, rootSchema));
      } else {
        if (propSchema['x-graphql-field-type'] === 'String' && typeof value !== 'string') {
          mapped[gqlKey] = String(value);
        } else {
          mapped[gqlKey] = value;
        }
      }
    } else {
      const gqlKey = toCamelCase(restKey);
      mapped[gqlKey] = value;
    }
  }
  return mapped;
}

function toCamelCase(str) {
  return str
    .replace(/[-_\s]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ""))
    .replace(/^[A-Z]/, (c) => c.toLowerCase());
}

async function convertEndpointsAtRuntime(gatewayDir) {
  const { config } = loadEndpointsConfig(gatewayDir);
  const { Converter } = await import('@json-schema-x-graphql/core');
  const converterInstance = new Converter();
  const artifactsByName = new Map();

  const bindingEntries = [];
  for (const endpoint of config.endpoints) {
    const schemaRefs = collectEndpointSchemas(gatewayDir, endpoint);
    if (schemaRefs.length !== 1) {
      throw new Error(
        `Endpoint "${endpoint.name}" references ${schemaRefs.length} distinct schema files; expected exactly 1.`,
      );
    }
    const primarySchemaRef = schemaRefs[0];
    const jsonSchema = JSON.parse(fs.readFileSync(primarySchemaRef.absolutePath, 'utf8'));
    const conversionResult = await converterInstance.convert({
      jsonSchema,
      options: DEFAULT_CONVERTER_OPTIONS,
    });

    if (!conversionResult.success || !conversionResult.output) {
      console.error(`Conversion errors for ${primarySchemaRef.relativePosixPath}:`, conversionResult.diagnostics);
      throw new Error(`Failed to convert schema ${primarySchemaRef.relativePosixPath}`);
    }

    artifactsByName.set(endpoint.name, {
      name: endpoint.name,
      sdl: formatCompiledSdl(conversionResult.output),
      jsonSchema,
      bindingsPath: null,
    });
    bindingEntries.push({ endpoint, jsonSchema });
  }

  return { config, artifactsByName, restBindings: buildRestBindingsDocument(bindingEntries) };
}

async function loadEndpointsForMode({ gatewayDir = __dirname, env = process.env, logger = console } = {}) {
  const mode = resolveCompileMode(env);
  if (mode === 'dev') {
    logger.warn(
      '[WARN] MESH_GATEWAY_COMPILE_MODE=dev: converting JSON Schemas at runtime instead of loading compiled artifacts.',
    );
    return {
      mode,
      ...(await convertEndpointsAtRuntime(gatewayDir)),
    };
  }

  return {
    mode,
    ...loadCompiledArtifacts({ gatewayDir }),
  };
}

// Request Translation Engine: Dynamically reads endpoints-config.yaml, interpolating
// incoming GraphQL arguments or entity representations to perform the downstream REST fetch.
async function executeRESTOperation(serviceConfig, operationNameOrEntity, args = {}, representations = null) {
  const op = serviceConfig.operations.find(o => o.field === operationNameOrEntity || o.entity === operationNameOrEntity);
  if (!op) {
    throw new Error(`Operation or Entity config not found for ${operationNameOrEntity} in service ${serviceConfig.name}`);
  }

  // 1. Interpolate path parameters: e.g. /json/{args.ip} -> /json/8.8.8.8
  let finalPath = op.path;
  for (const [k, v] of Object.entries(args)) {
    finalPath = finalPath.replace(`{args.${k}}`, encodeURIComponent(v));
  }
  if (representations) {
    for (const [k, v] of Object.entries(representations)) {
      finalPath = finalPath.replace(`{representations.${k}}`, encodeURIComponent(v));
    }
  }

  // 2. Interpolate query parameters: e.g. latitude: "{representations.latitude}"
  const params = {};
  if (op.query) {
    for (const [qKey, qValTemplate] of Object.entries(op.query)) {
      let finalVal = String(qValTemplate);
      for (const [k, v] of Object.entries(args)) {
        finalVal = finalVal.replace(`{args.${k}}`, v);
      }
      if (representations) {
        for (const [k, v] of Object.entries(representations)) {
          finalVal = finalVal.replace(`{representations.${k}}`, v);
        }
      }
      params[qKey] = finalVal;
    }
  }

  const headers = serviceConfig.userAgent ? { 'User-Agent': serviceConfig.userAgent } : {};
  const url = `${serviceConfig.baseUrl}${finalPath}`;
  console.log(`[Proxy REST - ${serviceConfig.name}] ${op.method || 'GET'} -> ${url} with params ${JSON.stringify(params)}`);

  const response = await axios({
    method: op.method || 'GET',
    url,
    params,
    headers
  });
  return response.data;
}

async function start() {
  console.log('=== Starting Federated REST Emulator & Stitching Gateway ===');

  const { mode, config, artifactsByName, restBindings } = await loadEndpointsForMode({ gatewayDir: __dirname });
  const restEngine = new RESTOrchestrationEngine(
    restBindings ?? { bindingsFormatVersion: '1.0', bindings: {} },
    axios,
  );
  console.log(`Loaded endpoints-config.yaml with ${config.endpoints.length} services (mode: ${mode}).\n`);

  const endpointsByName = new Map(config.endpoints.map(endpoint => [endpoint.name, endpoint]));

  function requireEndpointArtifact(name) {
    const serviceConfig = endpointsByName.get(name);
    const artifact = artifactsByName.get(name);
    if (!serviceConfig || !artifact) {
      throw new Error(`Missing configuration or SDL artifact for endpoint "${name}".`);
    }
    return { serviceConfig, artifact };
  }

  const { serviceConfig: nominatimConfig, artifact: fwdRes } = requireEndpointArtifact('NominatimGeocoding');
  const { serviceConfig: bigDataCloudConfig, artifact: revRes } = requireEndpointArtifact('BigDataCloudReverseGeocoding');
  const { serviceConfig: ipConfig, artifact: ipRes } = requireEndpointArtifact('IpApiGeocoding');
  const { serviceConfig: zipConfig, artifact: zipRes } = requireEndpointArtifact('ZippopotamGeocoding');

  console.log('✔ Loaded Nominatim Subgraph SDL.');
  console.log('✔ Loaded BigDataCloud Subgraph SDL.');
  console.log('✔ Loaded IP-API Subgraph SDL.');
  console.log('✔ Loaded Zippopotam Subgraph SDL.\n');

  // =========================================================================
  // SUBGRAPH A: Nominatim (Forward Geocoding)
  // =========================================================================
  const fwdTypeDefs = gql(fwdRes.sdl);
  const fwdSchemaObj = fwdRes.jsonSchema;
  
  const fwdResolvers = {
    Query: {
      geocode: async (_, args) => {
        try {
          // Declarative x-rest-binding via RESTOrchestrationEngine; the
          // engine applies responseMapping, so the result is already
          // GraphQL-shaped. Other subgraphs keep executeRESTOperation.
          return await restEngine.execute('NominatimGeocoding', 'query.geocode', { args });
        } catch (err) {
          console.error('[Nominatim Subgraph] REST Error:', err.message);
          throw new Error('Failed to query Nominatim REST API');
        }
      }
    }
  };
  
  const fwdSubgraph = new ApolloServer({
    schema: buildSubgraphSchema([{ typeDefs: fwdTypeDefs, resolvers: fwdResolvers }])
  });
  const { url: fwdUrl } = await startStandaloneServer(fwdSubgraph, { listen: { port: 4001 } });
  console.log(`🚀 Nominatim Subgraph running at: ${fwdUrl}`);
  
  // =========================================================================
  // SUBGRAPH B: BigDataCloud (Reverse Geocoding)
  // =========================================================================
  const revTypeDefs = gql(revRes.sdl);
  const revSchemaObj = revRes.jsonSchema;
  
  const revResolvers = {
    GeocodedLocation: {
      __resolveReference: async (representation) => {
        try {
          const data = await executeRESTOperation(bigDataCloudConfig, 'GeocodedLocation', {}, representation);
          const mapped = mapRestToGraphQL(data, revSchemaObj);
          mapped.latitude = representation.latitude;
          mapped.longitude = representation.longitude;
          return mapped;
        } catch (err) {
          console.error('[BigDataCloud Subgraph] REST Error:', err.message);
          throw new Error('Failed to query BigDataCloud REST API');
        }
      }
    }
  };
  
  const revSubgraph = new ApolloServer({
    schema: buildSubgraphSchema([{ typeDefs: revTypeDefs, resolvers: revResolvers }])
  });
  const { url: revUrl } = await startStandaloneServer(revSubgraph, { listen: { port: 4002 } });
  console.log(`🚀 BigDataCloud Subgraph running at: ${revUrl}`);
  
  // =========================================================================
  // SUBGRAPH C: IP-API (IP Geocoding)
  // =========================================================================
  const ipTypeDefs = gql(ipRes.sdl);
  const ipSchemaObj = ipRes.jsonSchema;
  
  const ipResolvers = {
    Query: {
      geocodeIP: async (_, args) => {
        try {
          const data = await executeRESTOperation(ipConfig, 'geocodeIP', args);
          return mapRestToGraphQL(data, ipSchemaObj);
        } catch (err) {
          console.error('[IP-API Subgraph] REST Error:', err.message);
          throw new Error('Failed to query IP-API REST API');
        }
      }
    },
    IpLocation: {
      details: (parent) => {
        if (parent.latitude && parent.longitude) {
          return {
            __typename: 'GeocodedLocation',
            latitude: String(parent.latitude),
            longitude: String(parent.longitude)
          };
        }
        return null;
      }
    }
  };
  
  const ipSubgraph = new ApolloServer({
    schema: buildSubgraphSchema([{ typeDefs: ipTypeDefs, resolvers: ipResolvers }])
  });
  const { url: ipUrl } = await startStandaloneServer(ipSubgraph, { listen: { port: 4003 } });
  console.log(`🚀 IP-API Subgraph running at: ${ipUrl}`);
  
  // =========================================================================
  // SUBGRAPH D: Zippopotam (ZIP Code Geocoding)
  // =========================================================================
  const zipTypeDefs = gql(zipRes.sdl);
  const zipSchemaObj = zipRes.jsonSchema;
  
  const zipResolvers = {
    Query: {
      geocodeZip: async (_, args) => {
        const normalizedArgs = { ...args, countryCode: args.countryCode.toLowerCase() };
        try {
          const data = await executeRESTOperation(zipConfig, 'geocodeZip', normalizedArgs);
          return mapRestToGraphQL(data, zipSchemaObj);
        } catch (err) {
          console.error('[Zippopotam Subgraph] REST Error:', err.message);
          throw new Error('Failed to query Zippopotam REST API');
        }
      }
    },
    ZipPlace: {
      details: (parent) => {
        if (parent.latitude && parent.longitude) {
          return {
            __typename: 'GeocodedLocation',
            latitude: String(parent.latitude),
            longitude: String(parent.longitude)
          };
        }
        return null;
      }
    }
  };
  
  const zipSubgraph = new ApolloServer({
    schema: buildSubgraphSchema([{ typeDefs: zipTypeDefs, resolvers: zipResolvers }])
  });
  const { url: zipUrl } = await startStandaloneServer(zipSubgraph, { listen: { port: 4004 } });
  console.log(`🚀 Zippopotam Subgraph running at: ${zipUrl}`);
  
  // =========================================================================
  // STITCHED ROUTER GATEWAY
  // =========================================================================
  console.log('\nStarting API Gateway Router & composing all 4 subgraphs...');
  
  const gateway = new ApolloGateway({
    supergraphSdl: new IntrospectAndCompose({
      subgraphs: [
        { name: 'nominatim', url: 'http://localhost:4001/' },
        { name: 'bigdatacloud', url: 'http://localhost:4002/' },
        { name: 'ipapi', url: 'http://localhost:4003/' },
        { name: 'zippopotam', url: 'http://localhost:4004/' }
      ]
    })
  });
  
  const gatewayServer = new ApolloServer({ gateway });
  const { url: gatewayUrl } = await startStandaloneServer(gatewayServer, { listen: { port: 4000 } });
  
  console.log(`\n🎉 Gateway Stitched Router running successfully!`);
  console.log(`👉 Query Interface Available at: ${gatewayUrl}`);
  console.log('------------------------------------------------------------\n');
}

if (require.main === module) {
  start().catch(err => {
    console.error('Fatal gateway startup error:', err);
    process.exit(1);
  });
}

module.exports = {
  executeRESTOperation,
  loadEndpointsForMode,
  mapRestToGraphQL,
  start,
};
